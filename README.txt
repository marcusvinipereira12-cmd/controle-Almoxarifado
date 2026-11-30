ALMOXARIFADO — CERIMONIAL DRPC-RO

ESTRUTURA
- index.html: estrutura da página
- assets/css/style.css: estilos visuais
- assets/js/app.js: funcionamento do sistema
- assets/js/supabase-config.js: URL e chave pública do Supabase
- assets/img/: pasta reservada para imagens

O QUE FOI ALTERADO NESTA ETAPA
- Removida a lista fixa de 41 materiais do JavaScript.
- Removido o login demonstrativo admin/123456.
- Login individual integrado ao Supabase Auth.
- Validação do usuário na tabela almox_usuarios (user_id, nome, email, perfil, ativo).
- Consulta das categorias em almox_categorias.
- Consulta e cadastro/edição de materiais em almox_materiais.
- A tela de usuários consulta almox_usuarios.
- Preservados o layout, as telas e a impressão de cautela em duas vias A4.

CONFIGURAÇÃO OBRIGATÓRIA ANTES DE ABRIR
1. Abra assets/js/supabase-config.js no VS Code.
2. No Supabase, entre em Project Settings > API.
3. Copie a Project URL e a chave publicável (anon) do projeto.
4. Cole os dois valores nos campos url e anonKey do arquivo.
5. Salve o arquivo e abra o sistema pelo servidor local.

IMPORTANTE SOBRE SEGURANÇA E FUNCIONALIDADES
- Use somente a chave publicável/anon no navegador. NUNCA use service_role.
- O usuário precisa existir no Supabase Auth e ter uma linha ativa em almox_usuarios.
- Os materiais e categorias são lidos do Supabase. O cadastro/edição de materiais também grava no Supabase.
- Cautelas e devoluções estão temporariamente bloqueadas nesta etapa. Elas precisam ser implementadas por funções SQL transacionais (RPC), para que a baixa e a devolução do estoque ocorram atomicamente e não haja divergência entre computadores.
- O cadastro de novos usuários também está temporariamente bloqueado no navegador. Deve ser feito por função administrativa protegida (Edge Function), nunca expondo a service_role.
- Não apague os dados antigos do navegador nem faça limpeza do banco. Os 41 materiais e 9 categorias migrados permanecem no Supabase.
- Fotos ainda precisam de integração com Supabase Storage antes de serem tratadas como armazenamento definitivo.

COMO ABRIR
1. Extraia a pasta do ZIP.
2. Abra a pasta no Visual Studio Code.
3. No terminal, dentro da pasta do projeto, execute: python -m http.server 8000
4. Abra http://localhost:8000

Se aparecer erro de conexão, confira primeiro a URL/chave em supabase-config.js e as políticas RLS das tabelas almox_usuarios, almox_categorias e almox_materiais.
