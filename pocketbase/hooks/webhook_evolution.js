routerAdd('POST', '/backend/v1/webhook/evolution', (e) => {
  // Autenticação: a Evolution API envia o segredo no header `apikey`.
  // Falha fechado: sem segredo configurado ou sem correspondência, rejeita antes de ler o corpo.
  // Comparação em tempo constante, feita inline (hooks não podem usar declarações de topo).
  let expectedKey = ''
  try {
    expectedKey = $secrets.get('EVOLUTION_API_KEY') || ''
  } catch (_) {
    expectedKey = ''
  }
  let providedKey = ''
  try {
    providedKey = e.request.header.get('apikey') || ''
  } catch (_) {
    providedKey = ''
  }
  let diff = expectedKey.length === providedKey.length ? 0 : 1
  for (let i = 0; i < providedKey.length; i++) {
    diff |= providedKey.charCodeAt(i) ^ (expectedKey.charCodeAt(i) || 0)
  }
  if (!expectedKey || diff !== 0) {
    return e.json(401, { error: 'unauthorized' })
  }

  const body = e.requestInfo().body
  if (!body) return e.json(200, { ok: true })

  const instanceName = body.instance
  if (!instanceName) return e.json(200, { ok: true })

  try {
    const instance = $app.findFirstRecordByData('whatsapp_instances', 'instance_name', instanceName)
    const userId = instance.getString('user_id')

    if (body.event === 'connection.update' || body.event === 'CONNECTION_UPDATE') {
      const state = body.data?.state
      if (state === 'open') {
        instance.set('status', 'connected')
        $app.saveNoValidate(instance)
      } else if (state === 'close' || state === 'refused') {
        instance.set('status', 'disconnected')
        $app.saveNoValidate(instance)
      }
      return e.json(200, { ok: true })
    }

    if (body.event === 'messages.upsert' || body.event === 'MESSAGES_UPSERT') {
      const msgData = body.data?.message
      if (!msgData) return e.json(200, { ok: true })

      const remoteJid = body.data?.key?.remoteJid
      if (!remoteJid || remoteJid === 'status@broadcast') return e.json(200, { ok: true })

      const fromMe = body.data?.key?.fromMe
      const messageId = body.data?.key?.id
      const pushName = body.data?.pushName || remoteJid.split('@')[0]

      // Nome do lead (coleção Leads) pelo telefone normalizado 55+DDD+número;
      // pushName de mensagens de saída carrega o nome do PRÓPRIO remetente,
      // por isso nunca é usado quando existe lead com esse telefone.
      var leadName = ''
      var contactPhoneDigits = (remoteJid.split('@')[0] || '').replace(/\D/g, '')
      var isGroupJid = remoteJid.indexOf('@g.us') !== -1
      if (!isGroupJid && contactPhoneDigits.length >= 10) {
        var normalized = contactPhoneDigits
        if (normalized.length === 10 || normalized.length === 11) normalized = '55' + normalized
        var leadCandidates = []
        try {
          leadCandidates = $app.findRecordsByFilter(
            'Leads',
            'phone ~ "' + normalized.slice(-10) + '"',
            '-created',
            1,
            0,
          )
        } catch (_) {}
        if (leadCandidates.length > 0) leadName = leadCandidates[0].getString('name') || ''
      }

      let type = 'text'
      let mimeType = ''
      let fileName = ''
      let mediaBase64 = ''
      let text = ''

      const extFromMime = (mt) => {
        if (!mt) return ''
        const sub = mt.split(';')[0].split('/')[1] || ''
        if (sub === 'jpeg') return 'jpg'
        if (sub === 'mpeg') return 'mp3'
        if (sub === 'quicktime') return 'mov'
        if (sub.indexOf('ogg') !== -1) return 'ogg'
        return sub
      }

      if (msgData.imageMessage) {
        type = 'image'
        mimeType = msgData.imageMessage.mimetype || 'image/jpeg'
        text = msgData.imageMessage.caption || ''
        fileName = 'image.' + (extFromMime(mimeType) || 'jpg')
      } else if (msgData.audioMessage) {
        type = 'audio'
        mimeType = msgData.audioMessage.mimetype || 'audio/ogg'
        fileName = 'audio.' + (extFromMime(mimeType) || 'ogg')
      } else if (msgData.documentMessage) {
        type = 'document'
        mimeType = msgData.documentMessage.mimetype || 'application/octet-stream'
        fileName = msgData.documentMessage.fileName || 'document'
        text = msgData.documentMessage.caption || ''
      } else if (msgData.videoMessage) {
        type = 'video'
        mimeType = msgData.videoMessage.mimetype || 'video/mp4'
        text = msgData.videoMessage.caption || ''
        fileName = 'video.' + (extFromMime(mimeType) || 'mp4')
      } else {
        if (msgData.conversation) text = msgData.conversation
        else if (msgData.extendedTextMessage?.text) text = msgData.extendedTextMessage.text
      }

      if (type !== 'text') {
        const evoUrl = $secrets.get('EVOLUTION_API_URL')
        const evoKey = $secrets.get('EVOLUTION_API_KEY')
        if (evoUrl && evoKey) {
          try {
            let evoUrlSanitized = evoUrl
            if (evoUrlSanitized.endsWith('/')) evoUrlSanitized = evoUrlSanitized.slice(0, -1)

            const mediaRes = $http.send({
              url: evoUrlSanitized + '/chat/getBase64FromMediaMessage/' + instanceName,
              method: 'POST',
              headers: { apikey: evoKey, 'Content-Type': 'application/json' },
              body: JSON.stringify({
                message: {
                  key: body.data?.key,
                  message: msgData,
                },
                convertToMp4: false,
              }),
              timeout: 30,
            })

            const ok = mediaRes.statusCode >= 200 && mediaRes.statusCode < 300
            if (ok && mediaRes.json && mediaRes.json.base64) {
              mediaBase64 = mediaRes.json.base64
            } else {
              let rawBody = ''
              try {
                if (mediaRes.body) rawBody = new TextDecoder().decode(mediaRes.body)
              } catch (_) {}
              $app
                .logger()
                .warn(
                  'getBase64FromMediaMessage Failed',
                  'instance',
                  instanceName,
                  'statusCode',
                  mediaRes.statusCode,
                  'response',
                  mediaRes.json ? JSON.stringify(mediaRes.json) : rawBody,
                )
            }
          } catch (e) {
            $app.logger().warn('Failed to fetch media base64', 'error', String(e))
          }
        }
      }

      let contact
      try {
        const records = $app.findRecordsByFilter(
          'whatsapp_contacts',
          `user_id = {:userId} && remote_jid = {:jid}`,
          '-created',
          1,
          0,
          { userId: userId, jid: remoteJid },
        )
        if (records.length > 0) {
          contact = records[0]
        } else {
          throw new Error('Not found')
        }
      } catch (_) {
        const contactsCol = $app.findCollectionByNameOrId('whatsapp_contacts')
        contact = new Record(contactsCol)
        contact.set('user_id', userId)
        contact.set('instance_id', instance.id)
        contact.set('remote_jid', remoteJid)
        // Nome do lead tem prioridade; pushName só quando não há lead (ou sem nome).
        contact.set('name', leadName || pushName)
        contact.set('phone', remoteJid.split('@')[0])
      }

      contact.set('last_message', type !== 'text' ? '📷 Mídia' : text)
      contact.set('last_message_at', new Date().toISOString())
      // Contato existente: NÃO sobrescrever o nome já gravado com o pushName da mensagem.
      if (!contact.id || !contact.getString('name')) {
        contact.set('name', leadName || pushName)
      }
      $app.saveNoValidate(contact)

      var messageCreated = false
      try {
        $app.findFirstRecordByData('whatsapp_messages', 'message_id', messageId)
      } catch (_) {
        messageCreated = true
        const msgsCol = $app.findCollectionByNameOrId('whatsapp_messages')
        const msgRecord = new Record(msgsCol)
        msgRecord.set('user_id', userId)
        msgRecord.set('instance_id', instance.id)
        msgRecord.set('contact_id', contact.id)
        msgRecord.set('remote_jid', remoteJid)
        msgRecord.set('message_id', messageId)
        msgRecord.set('direction', fromMe ? 'out' : 'in')
        msgRecord.set('body', text)
        msgRecord.set('type', type)
        msgRecord.set('mime_type', mimeType)
        msgRecord.set('file_name', fileName)
        msgRecord.set('caption', text)
        msgRecord.set('sent_at', new Date().toISOString())

        if (mediaBase64) {
          try {
            const b64 = mediaBase64.replace(/[^A-Za-z0-9+/=]/g, '')
            const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
            const lookup = new Uint8Array(256)
            for (let i = 0; i < chars.length; i++) lookup[chars.charCodeAt(i)] = i

            let bufferLength = b64.length * 0.75
            if (b64[b64.length - 1] === '=') bufferLength--
            if (b64[b64.length - 2] === '=') bufferLength--

            const bytes = new Uint8Array(bufferLength)
            let p = 0
            for (let i = 0; i < b64.length; i += 4) {
              let encoded1 = lookup[b64.charCodeAt(i)]
              let encoded2 = lookup[b64.charCodeAt(i + 1)]
              let encoded3 = lookup[b64.charCodeAt(i + 2)]
              let encoded4 = lookup[b64.charCodeAt(i + 3)]
              bytes[p++] = (encoded1 << 2) | (encoded2 >> 4)
              if (p < bufferLength) bytes[p++] = ((encoded2 & 15) << 4) | (encoded3 >> 2)
              if (p < bufferLength) bytes[p++] = ((encoded3 & 3) << 6) | (encoded4 & 63)
            }
            msgRecord.set('media_file', $filesystem.fileFromBytes(bytes, fileName || 'media'))
          } catch (e) {
            $app.logger().warn('Failed to parse media base64', 'error', String(e))
          }
        }

        $app.saveNoValidate(msgRecord)
      }

      var contactPhone = contact.getString('phone')
      if (contactPhone) {
        var cleanPhone = contactPhone.replace(/\D/g, '')
        var lead = null
        try {
          lead = $app.findFirstRecordByFilter('Leads', 'phone = "' + contactPhone + '"')
        } catch (_) {
          if (cleanPhone.length >= 10) {
            try {
              lead = $app.findFirstRecordByFilter(
                'Leads',
                'phone ~ "' + cleanPhone.slice(-10) + '"',
              )
            } catch (_) {}
          }
        }

        if (!lead && !fromMe) {
          try {
            var leadsCol = $app.findCollectionByNameOrId('Leads')
            lead = new Record(leadsCol)
            lead.set('name', pushName)
            lead.set('phone', contactPhone)
            lead.set('etapa_pipeline', '1. Novo Lead')
            lead.set('vend_resp', userId)
            lead.set('pending_interaction', true)
            $app.saveNoValidate(lead)
          } catch (createErr) {
            $app.logger().error('Failed to auto-create Lead', 'error', String(createErr))
          }
        } else if (lead) {
          var needsUpdate = false
          if (!lead.getString('vend_resp')) {
            lead.set('vend_resp', userId)
            needsUpdate = true
          }
          if (fromMe) {
            if (lead.getBool('pending_interaction')) {
              lead.set('pending_interaction', false)
              needsUpdate = true
            }
          } else {
            if (!lead.getBool('pending_interaction')) {
              lead.set('pending_interaction', true)
              needsUpdate = true
            }
          }
          if (needsUpdate) {
            $app.saveNoValidate(lead)
          }
        }

        if (messageCreated && fromMe && lead) {
          var hasIncoming = false
          try {
            var inMsgs = $app.findRecordsByFilter(
              'whatsapp_messages',
              'contact_id = "' + contact.id + '" && direction = "in"',
              '-created',
              1,
              0,
            )
            hasIncoming = inMsgs.length > 0
          } catch (_) {}

          if (!hasIncoming) {
            var vRespId = lead.getString('vend_resp')
            if (vRespId) {
              var nowStr = new Date().toISOString().replace('T', ' ')
              var m = null
              try {
                var mRecs = $app.findRecordsByFilter(
                  'Metas',
                  'vend_resp = "' +
                    lead.id +
                    '" && periodo_in <= "' +
                    nowStr +
                    '" && periodo_fin >= "' +
                    nowStr +
                    '"',
                  '-created',
                  1,
                  0,
                )
                if (mRecs.length > 0) m = mRecs[0]
              } catch (_) {}

              if (!m) {
                try {
                  var mCol = $app.findCollectionByNameOrId('Metas')
                  m = new Record(mCol)
                  m.set('vend_resp', lead.id)
                  m.set(
                    'periodo_in',
                    new Date(new Date().getFullYear(), 0, 1).toISOString().replace('T', ' '),
                  )
                  m.set(
                    'periodo_fin',
                    new Date(new Date().getFullYear(), 11, 31, 23, 59, 59)
                      .toISOString()
                      .replace('T', ' '),
                  )
                  m.set('r_abord_prospec_ativa', 0)
                  m.set('r_vendas', 0)
                  m.set('r_faturamento', 0)
                  m.set('r_leads_recebidos', 0)
                  m.set('r_apresent_consult', 0)
                  m.set('m_leads_recebidos', 0)
                  m.set('m_abord_prospec_ativa', 0)
                  m.set('m_apresent_consult', 0)
                  m.set('m_vendas', 0)
                  m.set('m_faturamento', 0)
                } catch (_) {}
              }

              if (m) {
                m.set('r_abord_prospec_ativa', (m.getInt('r_abord_prospec_ativa') || 0) + 1)
                $app.saveNoValidate(m)
              }
            }
          }
        }
      }
    }
  } catch (err) {
    $app.logger().error('Webhook Error', 'error', String(err))
  }

  return e.json(200, { ok: true })
})
