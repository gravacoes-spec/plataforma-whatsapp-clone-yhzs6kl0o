// Libera list/view/update das tarefas também para o responsável (user_resp).
// Antes, apenas o criador (user_id) e perfis Gestor/Suporte enxergavam as tarefas;
// o vendedor atribuído via user_resp não as via na tela "Minhas Tarefas".
// Idempotente: regras já contendo o termo 'user_resp = @request.auth.id' nas três
// regras não são regravadas; create e delete ficam como estão.
migrate(
  (app) => {
    const col = app.findCollectionByNameOrId('tasks')

    const sufixo = ' || user_resp = @request.auth.id'

    const regraListAtual = col.listRule || ''
    if (regraListAtual.indexOf('user_resp = @request.auth.id') === -1) {
      col.listRule = regraListAtual + sufixo
    }

    const regraViewAtual = col.viewRule || ''
    if (regraViewAtual.indexOf('user_resp = @request.auth.id') === -1) {
      col.viewRule = regraViewAtual + sufixo
    }

    const regraUpdateAtual = col.updateRule || ''
    if (regraUpdateAtual.indexOf('user_resp = @request.auth.id') === -1) {
      col.updateRule = regraUpdateAtual + sufixo
    }

    app.save(col)
  },
  (app) => {
    const col = app.findCollectionByNameOrId('tasks')

    // Reverte para o estado anterior (sem o termo user_resp nas regras list/view/update).
    const regra =
      "@request.auth.id != '' && (@request.auth.perfil_acess = 'Gestor' || @request.auth.perfil_acess = 'Suporte' || user_id = @request.auth.id)"
    col.listRule = regra
    col.viewRule = regra
    col.updateRule = regra
    app.save(col)
  },
)
