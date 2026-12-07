routerAdd(
  'GET',
  '/backend/v1/instance/{id}/status',
  (e) => {
    const id = e.request.pathValue('id')
    let instance
    try {
      instance = $app.findRecordById('whatsapp_instances', id)
    } catch (_) {
      return e.notFoundError('Instance not found')
    }

    if (instance.getString('user_id') !== e.auth?.id) {
      return e.forbiddenError('Access denied')
    }

    let evoUrl = $secrets.get('EVOLUTION_API_URL') || ''
    const evoKey = $secrets.get('EVOLUTION_API_KEY') || ''
    const instanceName = instance.getString('instance_name')

    // Sem configuração ou sem resposta da Evolution, devolve o status gravado (não falha a tela).
    if (evoUrl && evoKey && instanceName) {
      if (evoUrl.endsWith('/')) {
        evoUrl = evoUrl.slice(0, -1)
      }
      try {
        const res = $http.send({
          url: evoUrl + '/instance/connectionState/' + instanceName,
          method: 'GET',
          headers: { apikey: evoKey },
          timeout: 15,
        })

        if (res.statusCode === 200 && res.json) {
          const state = res.json.instance?.state || res.json.state
          let status = ''
          if (state === 'open') status = 'connected'
          else if (state === 'connecting') status = 'connecting'
          else if (state === 'close') status = 'disconnected'

          if (status && status !== instance.getString('status')) {
            instance.set('status', status)
            $app.saveNoValidate(instance)
          }
        } else {
          $app.logger().warn('Evolution connectionState returned', 'status', res.statusCode)
        }
      } catch (err) {
        $app.logger().error('Evolution connectionState failed', 'error', String(err))
      }
    }

    return e.json(200, {
      status: instance.getString('status'),
      qrcode: instance.getString('qrcode'),
    })
  },
  $apis.requireAuth(),
)
