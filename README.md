# 2j-api-doc

## Acesso à documentação

O Builder, Swagger, Scalar e o arquivo OpenAPI exigem login. A primeira conta é
administradora; ela pode cadastrar as outras pessoas em **Contas e acessos**,
escolher os grupos visíveis e permitir ou não a edição de rotas. A conta
administradora sempre tem acesso completo. O editor OpenAPI completo é exclusivo
para administradores. Os grupos **Configurações** e **Login** ficam fixos no topo
da lista. A lista de rotas pode ser recolhida pelo botão **Ocultar rotas**.

Cada operação tem um painel lateral de exemplo à direita. Ele é gerado a partir da URL,
dos parâmetros e do body; ao editar uma rota, o campo **Exemplo da requisição**
permite substituir o texto livremente. O exemplo personalizado é salvo junto à
operação no OpenAPI. Use placeholders como `{{token}}` nos exemplos e nunca
grave credenciais reais neles. Administradores também podem editar e salvar o
exemplo diretamente na coluna lateral da rota.

A aba **Docs** aceita documentação em Markdown. Apenas o administrador pode
editar o texto; depois de salvo, ele é exibido formatado para as pessoas
autorizadas a acessar a rota.

Crie o administrador inicial uma única vez, definindo as credenciais apenas no
ambiente do servidor. O usuário escolhido também será a senha temporária e
deverá ser substituída no primeiro acesso. Para o administrador inicial pedido
para este ambiente:

```powershell
$env:BUILDER_ADMIN_USERNAME = "snakenorato1105"
npm run auth:bootstrap
Remove-Item Env:BUILDER_ADMIN_USERNAME
```

No primeiro login, use `snakenorato1105` como usuário e senha temporária. Crie
uma senha pessoal com pelo menos 12 caracteres quando solicitado. Contas
adicionais criadas pelo administrador também usam o próprio nome de usuário como
senha temporária e exigem a troca no primeiro acesso. Depois, inicie o servidor
normalmente com `npm start`. As contas e hashes de senha ficam em
`data/users.json`, fora do controle de versão. Senhas são armazenadas com scrypt;
sessões usam cookies HttpOnly e proteção CSRF. Mantenha esse arquivo em backup
seguro e não o publique.

Em produção, sirva o site somente por HTTPS e defina `NODE_ENV=production` para
habilitar cookies Secure. Esta implementação mantém sessões e limite de
tentativas em memória; use uma única instância do servidor e reinicie-a para
invalidar todas as sessões.