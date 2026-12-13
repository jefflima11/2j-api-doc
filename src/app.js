import builderRoutes from './routes/builder.routes.js';
import express from 'express';
import swaggerUi from 'swagger-ui-express';
import { apiReference } from '@scalar/express-api-reference';

import editorRoutes from './routes/editor.routes.js';
import openApiRoutes from './routes/openapi.routes.js';

const app = express();

app.use(express.json({ limit: '5mb' }));

app.use('/builder', builderRoutes);
// Página inicial
app.get('/', (req, res) => {
    res.send(`
        <!DOCTYPE html>
        <html lang="pt-BR">
        <head>
            <meta charset="UTF-8">
            <meta name="viewport" content="width=device-width, initial-scale=1">
            <title>2J Systems | API Documentation</title>

            <style>
                * { box-sizing: border-box; }

                body {
                    margin: 0;
                    min-height: 100vh;
                    display: flex;
                    align-items: center;
                    justify-content: center;
                    background: #101827;
                    color: white;
                    font-family: Arial, sans-serif;
                }

                .container {
                    width: 90%;
                    max-width: 750px;
                    text-align: center;
                }

                h1 { font-size: 36px; }

                p {
                    color: #aab4c5;
                    margin-bottom: 40px;
                }

                .options {
                    display: grid;
                    grid-template-columns: repeat(2, 1fr);
                    gap: 20px;
                }

                a {
                    padding: 30px;
                    border: 1px solid #344258;
                    border-radius: 12px;
                    color: white;
                    text-decoration: none;
                    background: #1b293d;
                    transition: .2s;
                }

                a:hover {
                    transform: translateY(-5px);
                    border-color: #38bdf8;
                }

                h2 { margin-top: 0; }

                span {
                    color: #aab4c5;
                    font-size: 14px;
                }

                @media (max-width: 550px) {
                    .options {
                        grid-template-columns: 1fr;
                    }
                }
            </style>
        </head>

        <body>
            <main class="container">
                <h1>2J Systems</h1>
                <p>Central de documentação das APIs</p>

                <div class="options">
                    <a href="/swagger">
                        <h2>Swagger UI</h2>
                        <span>Documentação técnica tradicional</span>
                    </a>

                    <a href="/scalar">
                        <h2>Scalar</h2>
                        <span>Documentação moderna e interativa</span>
                    </a>

                    <a href="/editor">
                        <h2>Swagger Editor</h2>
                        <span>Criação e edição OpenAPI</span>
                    </a>

                    <a href="/openapi.yaml">
                        <h2>OpenAPI YAML</h2>
                        <span>Visualizar especificação</span>
                    </a>

                    <a href="/builder">
                        <h2>Construtor Visual</h2>
                        <span>Criação visual de endpoints OpenAPI</span>
                    </a>
                </div>
            </main>
        </body>
        </html>
    `);
});

// Rotas OpenAPI
app.use(openApiRoutes);

// Swagger UI: consulta o YAML atualizado a cada carregamento
app.use(
    '/swagger',
    swaggerUi.serve,
    swaggerUi.setup(null, {
        swaggerOptions: {
            url: '/openapi.yaml'
        }
    })
);

// Scalar: consulta o YAML atualizado
app.use(
    '/scalar',
    apiReference({
        url: '/openapi.yaml'
    })
);

// Swagger Editor
app.use('/editor', editorRoutes);

// Tratamento de erros
app.use((error, req, res, next) => {
    console.error(error);

    res.status(500).json({
        success: false,
        message: 'Erro interno do servidor.'
    });
});

export default app;
