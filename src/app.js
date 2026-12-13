import builderRoutes from './routes/builder.routes.js';
import express from 'express';
import swaggerUi from 'swagger-ui-express';
import { apiReference } from '@scalar/express-api-reference';

import editorRoutes from './routes/editor.routes.js';
import openApiRoutes from './routes/openapi.routes.js';

const app = express();

app.use(express.json({ limit: '5mb' }));

app.use('/builder', builderRoutes);
app.get('/', (req, res) => res.redirect('/builder'));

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
