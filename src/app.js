import builderRoutes from './routes/builder.routes.js';
import express from 'express';
import swaggerUi from 'swagger-ui-express';
import { apiReference } from '@scalar/express-api-reference';

import editorRoutes from './routes/editor.routes.js';
import openApiRoutes from './routes/openapi.routes.js';
import { hasValidCsrfToken, resolveSession } from './auth.js';

const app = express();

app.disable('x-powered-by');
app.use(express.json({ limit: '5mb' }));

const publicPaths = new Set([
    '/',
    '/builder',
    '/builder/',
    '/builder/builder.css',
    '/builder/builder.js',
    '/builder/api/auth/session',
    '/builder/api/auth/login'
]);
const safeMethods = new Set(['GET', 'HEAD', 'OPTIONS']);

app.use(async (req, res, next) => {
    if (publicPaths.has(req.path)) return next();

    try {
        const context = await resolveSession(req);
        if (!context) {
            res.set('Cache-Control', 'no-store');
            if (req.path.startsWith('/api/') || req.path.startsWith('/builder/api/')) {
                return res.status(401).json({ success: false, message: 'Faça login para continuar.' });
            }
            return res.redirect('/builder');
        }

        req.user = context.user;
        req.authContext = context;
        if (context.user.mustChangePassword
            && req.path !== '/builder/api/auth/password'
            && req.path !== '/builder/api/auth/logout') {
            if (req.path.startsWith('/api/') || req.path.startsWith('/builder/api/')) {
                return res.status(403).json({
                    success: false,
                    code: 'PASSWORD_CHANGE_REQUIRED',
                    message: 'Altere a senha temporária para continuar.'
                });
            }
            return res.status(403).send('Altere a senha temporária para continuar.');
        }
        if (req.path.startsWith('/editor') && !context.user.isAdmin) {
            return res.status(403).send('Apenas administradores podem acessar o editor OpenAPI.');
        }
        if (req.path === '/api/openapi' && req.method === 'PUT' && !context.user.isAdmin) {
            return res.status(403).json({ success: false, message: 'Apenas administradores podem alterar a especificação completa.' });
        }
        if (!safeMethods.has(req.method) && !hasValidCsrfToken(context, req.get('x-csrf-token'))) {
            return res.status(403).json({ success: false, message: 'Token de segurança inválido. Atualize a página e tente novamente.' });
        }
        res.set('Cache-Control', 'no-store');
        next();
    } catch (error) {
        next(error);
    }
});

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
