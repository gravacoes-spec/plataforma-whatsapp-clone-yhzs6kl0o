// Corrige contatos do WhatsApp criados com o pushName do REMETENTE
// (mensagens de saída/fromMe carregam o nome do próprio dono da instância,
// ex.: contato 559392079832 gravado como "Renan Azevedo" em vez do lead
// "Iara Rafaele"). Para cada contato individual (@s.whatsapp.net), busca o
// lead pelo telefone normalizado 55+DDD+número e grava o nome do lead.
// Idempotente: reexecutar não muda nada depois da primeira aplicação.
migrate(
  (app) => {
    const contacts = app.findRecordsByFilter(
      'whatsapp_contacts',
      'remote_jid ~ "@s.whatsapp.net"',
      '-created',
      0,
      0,
    )

    for (const contact of contacts) {
      const currentName = contact.getString('name') || ''
      const jid = contact.getString('remote_jid') || ''
      const digits = jid.split('@')[0].replace(/\D/g, '')
      if (!digits || digits.length < 10) continue

      const normalized = digits.length === 10 || digits.length === 11 ? '55' + digits : digits

      let lead = null
      try {
        const candidates = app.findRecordsByFilter(
          'Leads',
          'phone ~ "' + normalized.slice(-10) + '"',
          '-created',
          1,
          0,
        )
        if (candidates.length > 0) lead = candidates[0]
      } catch (_) {
        continue
      }

      const leadName = lead ? lead.getString('name') || '' : ''
      if (!leadName || leadName === currentName) continue

      contact.set('name', leadName)
      app.saveNoValidate(contact)
      console.log(
        'Contato renomeado para o nome do lead:',
        contact.id,
        '"' + currentName + '" -> "' + leadName + '"',
      )
    }
  },
  (app) => {
    // down: sem reversão — a correção de dados é mantida.
  },
)
