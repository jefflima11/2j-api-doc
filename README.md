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

### Deploy no Render Free com PostgreSQL

O Render Free não oferece disco persistente. Para manter as contas e alterações
da documentação entre deploys, configure um banco PostgreSQL externo. A
aplicação aceita qualquer PostgreSQL por `DATABASE_URL`; o plano gratuito do
[Neon](https://neon.com/pricing) é uma opção.

1. Crie um projeto gratuito no Neon e escolha uma região próxima do serviço no
   Render.
2. No Neon, abra **Connect** e copie a connection string PostgreSQL. Use a URL
   completa, incluindo os parâmetros SSL fornecidos pelo Neon.
3. No Render, abra o serviço e entre em **Environment**. Adicione:

   ```text
   NODE_ENV=production
   BUILDER_ADMIN_USERNAME=snakenorato1105
   DATABASE_URL=<cole aqui a connection string do Neon>
   ```

4. Salve com **Save and deploy**. O serviço deve iniciar com `npm start`.

Não configure `BUILDER_USERS_FILE` nem `BUILDER_OPENAPI_FILE` quando usar
`DATABASE_URL`. No primeiro início, o servidor cria a tabela e copia a
especificação OpenAPI do repositório se o banco ainda estiver vazio. A conta
inicial usa `snakenorato1105` como usuário e senha temporária; troque-a no
primeiro login.

Mantenha `DATABASE_URL` somente nas variáveis do Render; não a publique nem a
salve no repositório. Esta aplicação mantém sessões e limite de tentativas em
memória, portanto continue usando uma única instância do serviço.
