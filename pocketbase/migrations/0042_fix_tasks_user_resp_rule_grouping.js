// Normaliza as regras list/view/update de tasks: a migração 0041 anexou
// "|| user_resp = @request.auth.id" ao final da regra, o que pela precedência
// de operadores rompe a guarda de autenticação (A && (B) || C = (A && B) || C).
// Aqui as regras são regravadas por completo, com o termo do responsável DENTRO
// do grupo autenticado. Idempotente: grava a forma canônica em toda execução.
migrate(
  (app) => {
    const col = app.findCollectionByNameOrId('tasks')

    const regra =
      "@request.auth.id != '' && ((@request.auth.perfil_acess = 'Gestor' || @request.auth.perfil_acess = 'Suporte' || user_id = @request.auth.id) || user_resp = @request.auth.id)"
    col.listRule = regra
    col.viewRule = regra
    col.updateRule = regra
    app.save(col)
  },
  (app) => {
    const col = app.findCollectionByNameOrId('tasks')

    // Estado intermediário (como a 0041 deixou) para o down.
    const sufixo = ' || user_resp = @request.auth.id'
    const regraListAtual = col.listRule || ''
    col.listRule = regraListAtual.replace(sufixo, '')
    const regraViewAtual = col.viewRule || ''
    col.viewRule = regraViewAtual.replace(sufixo, '')
    const regraUpdateAtual = col.updateRule || ''
    col.updateRule = regraUpdateAtual.replace(sufixo, '')
    app.save(col)
  },
)
