const $ = (id) => document.getElementById(id);

const STORE = {
    order: '2j-builder-order-v1',
    variables: '2j-builder-variables-v1',
    environment: '2j-builder-environment-v1'
};

localStorage.removeItem('2j-builder-tokens-v1');
localStorage.removeItem('2j-builder-auth-token-v1');

let allEndpoints = [];
let environments = [];
let environmentDraft = [];
let selectedEnvironment = '';
let serverSessionId = '';
let activeRoute = null;
let editing = null;
let currentOperation = null;
let currentAuth = { type: 'none' };
let savedOrder = readJson(STORE.order, {});
let variables = readJson(STORE.variables, {});
let sessionTokens = Object.create(null);
let runtimeVariables = Object.create(null);
let collapsedGroups = new Set();

function readJson(key, fallback) {
    try {
        return JSON.parse(localStorage.getItem(key) || JSON.stringify(fallback));
    } catch {
        return fallback;
    }
}

function saveJson(key, value) {
    localStorage.setItem(key, JSON.stringify(value));
}

function esc(value) {
    return String(value ?? '').replace(/[&<>"']/g, (char) => ({
        '&': '&amp;',
        '<': '&lt;',
        '>': '&gt;',
        '"': '&quot;',
        "'": '&#39;'
    })[char]);
}

function routeKey(path, method) {
    return `${method.toUpperCase()} ${path}`;
}

function environmentKey() {
    return selectedEnvironment || 'default';
}

function routeValuesKey(path, method) {
    return `${environmentKey()}|${routeKey(path, method)}`;
}

function getRouteVariables(path, method, operation) {
    const key = routeValuesKey(path, method);
    const remembered = operation?.['x-builder-remember-values'] ? variables[key] || {} : {};
    return { ...remembered, ...(runtimeVariables[key] || {}) };
}

function setRouteVariable(path, method, key, value, operation = currentOperation) {
    const storageKey = routeValuesKey(path, method);
    runtimeVariables[storageKey] ??= {};
    runtimeVariables[storageKey][key] = value;
    if (operation?.['x-builder-remember-values']) {
        variables[storageKey] ??= {};
        variables[storageKey][key] = value;
        saveJson(STORE.variables, variables);
    }
}

function setRememberValues(path, method, enabled) {
    const storageKey = routeValuesKey(path, method);
    if (enabled) {
        variables[storageKey] = { ...(variables[storageKey] || {}), ...(runtimeVariables[storageKey] || {}) };
    } else {
        const suffix = `|${routeKey(path, method)}`;
        Object.keys(variables).filter((key) => key.endsWith(suffix)).forEach((key) => delete variables[key]);
    }
    saveJson(STORE.variables, variables);
}

function clearRouteValues(path, method) {
    const suffix = `|${routeKey(path, method)}`;
    Object.keys(variables).filter((key) => key.endsWith(suffix)).forEach((key) => delete variables[key]);
    Object.keys(runtimeVariables).filter((key) => key.endsWith(suffix)).forEach((key) => delete runtimeVariables[key]);
    saveJson(STORE.variables, variables);
}

function getToken() {
    return sessionTokens[environmentKey()] || '';
}

function setToken(value) {
    const token = String(value ?? '').trim().replace(/^Bearer\s+/i, '');
    if (token) sessionTokens[environmentKey()] = token;
    else delete sessionTokens[environmentKey()];
    updateTopAuth();
}

function updateTopAuth() {
    const token = getToken();
    const badge = $('topAuth');
    const tokenInput = $('tokenInput');
    if (tokenInput && document.activeElement !== tokenInput) tokenInput.value = token;
    const tokenCardStatus = $('tokenCardStatus');
    if (tokenCardStatus) tokenCardStatus.textContent = token ? 'Token informado' : 'Sem token';
    if (badge) {
        badge.className = `auth-badge ${token ? 'active' : ''}`;
        badge.innerHTML = token
            ? `<span class="auth-dot"></span><strong>Token informado</strong><span>${esc(environmentName())}</span>`
            : `<span class="auth-dot empty"></span><strong>Sem token</strong><span>${esc(environmentName())}</span>`;
    }
}

function environmentName() {
    const match = environments.find((item) => item.url === selectedEnvironment);
    return match?.description || 'Ambiente atual';
}

function renderEnvironmentOptions() {
    $('environmentSelect').innerHTML = environments.map((item) =>
        `<option value="${esc(item.url)}" ${item.url === selectedEnvironment ? 'selected' : ''}>${esc(item.description || item.url)}</option>`
    ).join('');
}

function renderEnvironmentRows() {
    $('environmentRows').innerHTML = environmentDraft.map((environment, index) => `
        <div class="environment-row" data-index="${index}">
            <div class="execution-field">
                <label for="environmentDescription${index}">Descrição</label>
                <input id="environmentDescription${index}" class="environment-description" value="${esc(environment.description || '')}" required>
            </div>
            <div class="execution-field">
                <label for="environmentUrl${index}">URL base</label>
                <input id="environmentUrl${index}" class="environment-url" type="url" value="${esc(environment.url || '')}" placeholder="https://api.exemplo.com" required>
            </div>
            <button type="button" class="danger remove-environment" data-index="${index}" ${environmentDraft.length === 1 ? 'disabled' : ''}>Remover</button>
        </div>
    `).join('');
}

function openEnvironmentManager() {
    environmentDraft = environments.map((environment) => ({ ...environment }));
    renderEnvironmentRows();
    $('environmentStatus').textContent = '';
    $('environmentManager').hidden = false;
    $('editEnvironments').setAttribute('aria-expanded', 'true');
    $('editEnvironments').textContent = 'Fechar ambientes';
}

function closeEnvironmentManager() {
    $('environmentManager').hidden = true;
    $('editEnvironments').setAttribute('aria-expanded', 'false');
    $('editEnvironments').textContent = 'Editar ambientes';
}

async function saveEnvironments(event) {
    event.preventDefault();
    const status = $('environmentStatus');
    const rows = [...$('environmentRows').querySelectorAll('.environment-row')];
    const servers = rows.map((row) => {
        const index = Number(row.dataset.index);
        return {
            ...environmentDraft[index],
            description: row.querySelector('.environment-description').value.trim(),
            url: row.querySelector('.environment-url').value.trim()
        };
    });

    try {
        const response = await fetch('/builder/api/environments', {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ servers })
        });
        const result = await response.json();
        if (!response.ok) throw new Error(result.message || 'Não foi possível salvar os ambientes.');

        const previousEnvironment = selectedEnvironment;
        const previousIndex = environments.findIndex((environment) => environment.url === previousEnvironment);
        const nextUrls = new Set(result.servers.map((environment) => environment.url));
        Object.keys(sessionTokens).filter((url) => !nextUrls.has(url)).forEach((url) => delete sessionTokens[url]);
        environments = result.servers;
        if (!environments.some((environment) => environment.url === previousEnvironment)) {
            const nextIndex = Math.min(Math.max(previousIndex, 0), environments.length - 1);
            selectedEnvironment = environments[nextIndex].url;
        }
        localStorage.setItem(STORE.environment, selectedEnvironment);
        renderEnvironmentOptions();
        updateTopAuth();
        environmentDraft = environments.map((environment) => ({ ...environment }));
        renderEnvironmentRows();
        status.textContent = 'Ambientes salvos com sucesso.';

        if (activeRoute && selectedEnvironment !== previousEnvironment) {
            await executeRoute(activeRoute.path, activeRoute.method);
        }
    } catch (error) {
        status.textContent = error.message;
    }
}

function findToken(data) {
    if (!data || typeof data !== 'object') return '';
    const keys = ['access_token', 'accessToken', 'token', 'tokens', 'jwt', 'id_token', 'idToken', 'authorization'];
    for (const key of keys) {
        if (typeof data[key] === 'string' && data[key].trim()) return data[key].trim();
    }
    for (const key of ['data', 'result', 'auth', 'payload']) {
        const found = findToken(data[key]);
        if (found) return found;
    }
    return '';
}

function isLoginRoute(path, operation) {
    return String(`${path || ''} ${operation?.summary || ''} ${operation?.operationId || ''}`)
        .toLowerCase()
        .includes('login');
}

function endpointId(endpoint) {
    return `${endpoint.tag || 'Geral'}|${endpoint.method}|${endpoint.path}`;
}

function moveItem(items, index, delta) {
    const target = index + delta;
    if (target < 0 || target >= items.length) return;
    [items[index], items[target]] = [items[target], items[index]];
}

async function refreshEndpoints() {
    try {
        const response = await fetch('/builder/api/endpoints');
        if (!response.ok) throw new Error('Falha ao listar endpoints');
        allEndpoints = await response.json();
        renderRoutes();
    } catch (error) {
        $('endpointList').innerHTML = `<span class="empty-state">${esc(error.message)}</span>`;
    }
}

function renderRoutes() {
    const query = $('routeSearch').value.trim().toLowerCase();
    const filtered = allEndpoints.filter((endpoint) =>
        `${endpoint.method} ${endpoint.path} ${endpoint.summary} ${endpoint.tag}`
            .toLowerCase()
            .includes(query));
    const groups = {};
    filtered.forEach((endpoint) => {
        const name = endpoint.tag || 'Geral';
        (groups[name] ??= []).push(endpoint);
    });

    const names = Object.keys(groups).sort((a, b) =>
        (savedOrder[`@group:${a}`] ?? 99999) - (savedOrder[`@group:${b}`] ?? 99999)
        || a.localeCompare(b));

    names.forEach((name) => {
        if (!collapsedGroups.has(name) && !collapsedGroups.has(`expanded:${name}`)) {
            collapsedGroups.add(name);
        }
    });

    names.forEach((name) => {
        groups[name].sort((a, b) =>
            (savedOrder[endpointId(a)] ?? 99999) - (savedOrder[endpointId(b)] ?? 99999)
            || a.path.localeCompare(b.path) || a.method.localeCompare(b.method));
    });

    $('endpointList').innerHTML = names.length ? names.map((name, groupIndex) => {
        const items = groups[name];
        const closed = collapsedGroups.has(name);
        return `<section class="route-group">
            <div class="route-group-head">
                <button type="button" class="route-group-toggle" data-action="toggle-group" data-group="${esc(name)}">
                    <span class="chevron">${closed ? '›' : '⌄'}</span>
                    <strong>${esc(name)}</strong>
                    <span class="route-count">${items.length}</span>
                </button>
                <div class="group-order-actions">
                    <button type="button" class="icon-button" title="Mover grupo para cima" data-action="group-up" data-group="${esc(name)}" data-index="${groupIndex}" ${groupIndex === 0 ? 'disabled' : ''}>↑</button>
                    <button type="button" class="icon-button" title="Mover grupo para baixo" data-action="group-down" data-group="${esc(name)}" data-index="${groupIndex}" ${groupIndex === names.length - 1 ? 'disabled' : ''}>↓</button>
                </div>
            </div>
            ${closed ? '' : `<div class="route-items">${items.map((endpoint, index) => `
                <div class="route-item ${activeRoute?.path === endpoint.path && activeRoute?.method === endpoint.method ? 'active' : ''}"
                    data-path="${esc(endpoint.path)}" data-method="${esc(endpoint.method)}" tabindex="0">
                    <span class="method ${esc(endpoint.method)}">${esc(endpoint.method)}</span>
                    <div class="route-info">
                        <strong>${esc(endpoint.summary || 'Operação sem nome')}</strong>
                    </div>
                    <div class="route-item-actions">
                        <button type="button" class="icon-button" title="Mover para cima" data-action="item-up" data-index="${index}" ${index === 0 ? 'disabled' : ''}>↑</button>
                        <button type="button" class="icon-button" title="Mover para baixo" data-action="item-down" data-index="${index}" ${index === items.length - 1 ? 'disabled' : ''}>↓</button>
                    </div>
                </div>`).join('')}</div>`}
        </section>`;
    }).join('') : '<span class="empty-state">Nenhuma rota encontrada.</span>';

    $('endpointList').querySelectorAll('[data-action]').forEach((button) => {
        button.addEventListener('click', (event) => {
            event.stopPropagation();
            const action = button.dataset.action;
            if (action === 'toggle-group') {
                const name = button.dataset.group;
                if (collapsedGroups.has(name)) {
                    collapsedGroups.delete(name);
                    collapsedGroups.add(`expanded:${name}`);
                } else {
                    collapsedGroups.add(name);
                    collapsedGroups.delete(`expanded:${name}`);
                }
                renderRoutes();
                return;
            }
            if (action === 'group-up' || action === 'group-down') {
                const index = Number(button.dataset.index);
                moveItem(names, index, action === 'group-up' ? -1 : 1);
                names.forEach((groupName, groupIndex) => {
                    savedOrder[`@group:${groupName}`] = groupIndex;
                });
                saveJson(STORE.order, savedOrder);
                renderRoutes();
                return;
            }
            const item = button.closest('.route-item');
            if (!item) return;
            const path = item.dataset.path;
            const method = item.dataset.method;
            const groupName = item.closest('.route-group').querySelector('.route-group-head strong').textContent;
            const items = groups[groupName];
            if (action === 'item-up' || action === 'item-down') {
                const index = Number(button.dataset.index);
                moveItem(items, index, action === 'item-up' ? -1 : 1);
                items.forEach((endpoint, i) => savedOrder[endpointId(endpoint)] = i);
                saveJson(STORE.order, savedOrder);
                renderRoutes();
            }
        });
    });

    $('endpointList').querySelectorAll('.route-item').forEach((item) => {
        const open = () => executeRoute(item.dataset.path, item.dataset.method);
        item.addEventListener('click', open);
        item.addEventListener('keydown', (event) => {
            if (event.key === 'Enter' || event.key === ' ') open();
        });
    });
}

async function loadEndpoint(path, method) {
    const response = await fetch(`/builder/api/endpoint?path=${encodeURIComponent(path)}&method=${encodeURIComponent(method)}`);
    const data = await response.json();
    if (!response.ok) throw new Error(data.message || 'Não foi possível carregar a operação.');
    return data;
}

async function executeRoute(path, method) {
    try {
        $('workspace').innerHTML = '<div class="loading-state">Carregando execução...</div>';
        const data = await loadEndpoint(path, method);
        activeRoute = { path, method };
        editing = null;
        currentOperation = data.operation;
        currentAuth = data.auth || { type: 'none' };
        renderExecution(path, method, data.operation, currentAuth);
        renderRoutes();
    } catch (error) {
        $('workspace').innerHTML = `<div class="error-panel">${esc(error.message)}</div>`;
    }
}

function postmanReferences(value) {
    if (typeof value !== 'string') return [];
    return [...value.matchAll(/\{\{\s*([^{}]+?)\s*\}\}/g)].map((match) => match[1]);
}

function jsonMedia(operation) {
    const requestContent = operation.requestBody?.content || {};
    return requestContent['application/json'] || Object.values(requestContent)[0] || {};
}

function operationFields(operation, auth = { type: 'none' }) {
    const fields = (operation.parameters || []).filter((parameter) => parameter.name).map((parameter) => ({
        key: `parameter:${parameter.in}:${parameter.name}`,
        name: parameter.name,
        location: parameter.in,
        required: Boolean(parameter.required),
        metadata: parameter.schema || {},
        references: [...new Set([
            ...postmanReferences(parameter.example),
            ...postmanReferences(parameter.schema?.example)
        ])]
    }));
    const media = jsonMedia(operation);
    const schema = media.schema || {};
    const bodyExample = media.example || operation.requestBody?.example || {};
    Object.entries(schema.properties || {}).forEach(([name, metadata]) => {
        const examples = [
            metadata.example,
            bodyExample?.[name],
            ...Object.values(media.examples || {}).map((item) => item?.value?.[name])
        ];
        fields.push({
            key: `body:${name}`,
            name,
            location: 'body',
            required: (schema.required || []).includes(name),
            metadata,
            references: [...new Set(examples.flatMap(postmanReferences))]
        });
    });
    if (auth.type === 'basic') {
        fields.push(
            { key: 'auth:basic:username', name: 'Username', location: 'auth', required: true, metadata: { description: 'Autenticação básica' }, references: [] },
            { key: 'auth:basic:password', name: 'Password', location: 'auth', required: true, metadata: { format: 'password', description: 'Autenticação básica' }, references: [] }
        );
    } else if (auth.type === 'apiKey') {
        fields.push({
            key: 'auth:apiKey:value',
            name: auth.name || 'API Key',
            location: 'auth',
            required: true,
            metadata: { format: 'password', description: `API Key enviada em ${auth.in || 'header'}` },
            references: []
        });
    }
    return fields;
}

function fieldInput(name, metadata = {}, value = '', key = name) {
    const format = String(metadata.format || '').toLowerCase();
    const type = format === 'password' || /password|senha|secret/i.test(name)
        ? 'password'
        : metadata.type === 'integer' || metadata.type === 'number'
            ? 'number'
            : metadata.type === 'boolean'
                ? 'checkbox'
                : 'text';
    const label = esc(metadata.title || name);
    const description = metadata.description ? `<small>${esc(metadata.description)}</small>` : '';
    if (Array.isArray(metadata.enum) && metadata.enum.length) {
        return `<div class="execution-field"><label>${label}${metadata.required ? ' *' : ''}</label>
            <select name="${esc(key)}" data-value-key="${esc(key)}" ${metadata.required ? 'required' : ''}>
                ${metadata.enum.map((item) => `<option value="${esc(item)}" ${String(item) === String(value) ? 'selected' : ''}>${esc(item)}</option>`).join('')}
            </select>${description}</div>`;
    }
    if (type === 'checkbox') {
        return `<div class="execution-field"><label class="check"><input type="checkbox" name="${esc(key)}" data-value-key="${esc(key)}" ${value === true || value === 'true' ? 'checked' : ''}> ${label}</label>${description}</div>`;
    }
    return `<div class="execution-field"><label>${label}${metadata.required ? ' *' : ''}</label>
        <input type="${type}" name="${esc(key)}" data-value-key="${esc(key)}" value="${esc(value ?? '')}" ${metadata.required ? 'required' : ''}
            placeholder="${esc(metadata.example ?? metadata.default ?? `Informe ${name}`)}">${description}</div>`;
}

function renderExecution(path, method, operation, auth = { type: 'none' }) {
    const variablesValues = getRouteVariables(path, method, operation);
    const jsonContent = jsonMedia(operation);
    const schema = jsonContent?.schema;
    const fields = operationFields(operation, auth);
    let html = `
        <div class="workspace-card execution-card">
            <div class="workspace-heading">
                <div>
                    <div class="execution-title"><span class="method ${esc(method)}">${esc(method)}</span><strong>${esc(path)}</strong></div>
                    <p>${esc(operation.summary || 'Executar operação')}</p>
                </div>
                <button type="button" class="secondary" id="openEdit">Editar rota</button>
            </div>
            <form id="runForm" class="execution-form">
                <div class="execution-grid" id="runFields">`;
    fields.forEach((field) => {
        const metadata = {
            ...field.metadata,
            title: field.name,
            description: field.location === 'body'
                ? field.metadata.description || ''
                : field.location === 'auth'
                    ? field.metadata.description
                    : field.location,
            required: field.required
        };
        html += fieldInput(field.name, metadata, variablesValues[field.key] ?? '', field.key);
    });
    html += `</div>
                <div class="execution-actions">
                    <button type="submit" id="confirmRun">Executar rota</button>
                </div>
            </form>
            <section class="response-panel" id="runResult" hidden>
                <div class="response-heading">
                    <strong>Resposta</strong>
                    <span id="responseStatus"></span>
                </div>
                <pre id="responseBody"></pre>
            </section>
        </div>`;
    $('workspace').innerHTML = html;

    $('runFields').querySelectorAll('input, select').forEach((input) => {
        const updateValue = () => {
            const value = input.type === 'checkbox' ? (input.checked ? 'true' : '') : input.value;
            setRouteVariable(path, method, input.dataset.valueKey, value, operation);
        };
        input.addEventListener('input', updateValue);
        input.addEventListener('change', updateValue);
    });

    $('openEdit').addEventListener('click', () => openEditor(path, method));
    $('runForm').addEventListener('submit', (event) => executeRequest(event, path, method, operation, jsonContent, schema, fields, auth));
}

async function executeRequest(event, path, method, operation, jsonContent, schema, fields, auth) {
    event.preventDefault();
    const values = {};
    fields.forEach((field) => {
        const input = [...event.currentTarget.querySelectorAll('[data-value-key]')]
            .find((element) => element.dataset.valueKey === field.key);
        if (input) values[field.key] = input.type === 'checkbox' ? String(input.checked) : input.value;
    });
    const result = $('runResult');
    const statusElement = $('responseStatus');
    const bodyElement = $('responseBody');
    result.hidden = false;
    statusElement.textContent = 'Executando...';
    statusElement.className = 'response-status pending';
    bodyElement.textContent = '';

    try {
        let finalPath = path;
        fields.filter((field) => field.location === 'path').forEach((field) => {
            const value = values[field.key];
            if (!value) throw new Error(`Informe o parâmetro: ${field.name}`);
            finalPath = finalPath.replace(`{${field.name}}`, encodeURIComponent(value));
        });

        const baseUrl = new URL(selectedEnvironment);
        const basePath = baseUrl.pathname.replace(/\/+$/, '');
        const url = new URL(`${basePath}/${finalPath.replace(/^\/+/, '')}`, baseUrl.origin);
        baseUrl.searchParams.forEach((value, key) => url.searchParams.append(key, value));
        fields.filter((field) => field.location === 'query').forEach((field) => {
            const value = values[field.key];
            if (value !== undefined && value !== '') url.searchParams.set(field.name, value);
        });

        const headers = { Accept: 'application/json' };
        fields.filter((field) => field.location === 'header').forEach((field) => {
            if (values[field.key]) headers[field.name] = values[field.key];
        });
        if (auth.type === 'bearer') {
            const token = getToken();
            if (!token) throw new Error('Informe o token Bearer no cartão de autenticação antes de executar esta rota.');
            headers.Authorization = `Bearer ${token}`;
        } else if (auth.type === 'basic') {
            const username = values['auth:basic:username'] || '';
            const password = values['auth:basic:password'] || '';
            const bytes = new TextEncoder().encode(`${username}:${password}`);
            const binary = [...bytes].map((byte) => String.fromCharCode(byte)).join('');
            headers.Authorization = `Basic ${btoa(binary)}`;
        } else if (auth.type === 'apiKey') {
            const value = values['auth:apiKey:value'];
            if (!value) throw new Error('Informe a API Key para esta rota.');
            if (auth.in === 'query') url.searchParams.set(auth.name, value);
            else headers[auth.name] = value;
        }

        const options = { method: method.toUpperCase(), headers };
        if (operation.requestBody && jsonContent) {
            const body = {};
            fields.filter((field) => field.location === 'body').forEach((field) => {
                const metadata = field.metadata;
                const value = values[field.key];
                if (value === '' || value === undefined) {
                    if (field.required) throw new Error(`Informe o campo obrigatório: ${field.name}`);
                    return;
                }
                let bodyValue = value;
                if (metadata.type === 'integer') bodyValue = Number.parseInt(value, 10);
                if (metadata.type === 'number') bodyValue = Number(value);
                if (metadata.type === 'boolean') bodyValue = value === 'true';
                body[field.name] = bodyValue;
            });
            headers['Content-Type'] = Object.keys(operation.requestBody.content || {})[0] || 'application/json';
            options.body = JSON.stringify(body);
        }

        const response = await fetch(url, options);
        const raw = await response.text();
        let data = raw;
        try { data = JSON.parse(raw); } catch {}

        if (response.ok && isLoginRoute(path, operation)) {
            const found = findToken(data);
            if (found) setToken(found);
        }

        statusElement.textContent = `${response.status} ${response.statusText}`;
        statusElement.className = `response-status ${response.ok ? 'success' : 'failure'}`;
        bodyElement.textContent = typeof data === 'string' ? data : JSON.stringify(data, null, 2);
    } catch (error) {
        statusElement.textContent = 'Falha na execução';
        statusElement.className = 'response-status failure';
        bodyElement.textContent = `${error.name || 'Erro'}: ${error.message}`;
    }
}

async function openEditor(path, method) {
    try {
        const data = await loadEndpoint(path, method);
        editing = { oldPath: path, oldMethod: method.toLowerCase() };
        renderEditor(data.operation, path, method, data.auth || { type: 'none' });
    } catch (error) {
        $('workspace').innerHTML = `<div class="error-panel">${esc(error.message)}</div>`;
    }
}

function renderEditor(operation, path, method, auth = { type: 'none' }) {
    let editorAuth = { ...auth };
    $('workspace').innerHTML = `
        <form id="editForm" class="workspace-card editor-card">
            <div class="workspace-heading">
                <div><h2 id="editorTitle">${editing ? 'Editar rota' : 'Nova rota'}</h2><p>Configuração da operação OpenAPI</p></div>
                ${editing ? '<button type="button" class="secondary" id="closeEditor">Cancelar edição</button>' : ''}
            </div>
            <div class="editor-grid">
                <div class="execution-field"><label>Método</label><select id="editMethod">${['GET','POST','PUT','PATCH','DELETE','OPTIONS','HEAD'].map((item) => `<option ${item === method ? 'selected' : ''}>${item}</option>`).join('')}</select></div>
                <div class="execution-field"><label>Caminho</label><input id="editPath" value="${esc(path || '')}" required></div>
                <div class="execution-field"><label>Resumo</label><input id="editSummary" value="${esc(operation?.summary || '')}" required></div>
                <div class="execution-field"><label>Grupo / tag</label><input id="editTag" value="${esc(operation?.tags?.[0] || 'Geral')}"></div>
            </div>
            <div class="execution-field"><label>Descrição</label><textarea id="editDescription">${esc(operation?.description || '')}</textarea></div>
            <h3>Autenticação</h3>
            <div class="execution-field auth-type-field">
                <label for="editAuthType">Auth type</label>
                <select id="editAuthType">
                    <option value="none">No Auth</option>
                    <option value="bearer">Bearer Token</option>
                    <option value="basic">Basic Auth</option>
                    <option value="apiKey">API Key</option>
                </select>
            </div>
            <div id="editAuthOptions"></div>
            <h3>Parâmetros</h3><div id="editParameters"></div>
            <button type="button" class="secondary" id="addEditParameter">+ Adicionar parâmetro</button>
            <h3>Request body</h3>
            <label class="check"><input type="checkbox" id="editBodyEnabled"> Possui corpo JSON</label>
            <label class="check remember-choice"><input type="checkbox" id="editRememberValues"> Lembrar valores dos parâmetros e do corpo neste navegador</label>
            <div id="editBodyFields" hidden>
                <label class="check"><input type="checkbox" id="editBodyRequired"> Corpo obrigatório</label>
                <div id="editProperties"></div>
                <button type="button" class="secondary" id="addEditProperty">+ Adicionar propriedade</button>
            </div>
            <h3>Respostas</h3><div id="editResponses"></div>
            <button type="button" class="secondary" id="addEditResponse">+ Adicionar resposta</button>
            ${editing ? `<div class="editor-actions"><button type="submit" class="primary">Salvar alterações</button><button type="button" class="danger" id="deleteRoute">Excluir rota</button></div>` : '<div class="editor-actions"><button type="submit" class="primary">Criar rota</button></div>'}
            <p id="editStatus" class="muted"></p>
        </form>`;

    const parameterContainer = $('editParameters');
    (operation?.parameters || []).forEach((parameter) => {
        parameterContainer.insertAdjacentHTML('beforeend', parameterEditor(parameter));
    });
    const jsonContent = operation?.requestBody?.content?.['application/json'];
    const schema = jsonContent?.schema;
    $('editBodyEnabled').checked = Boolean(schema);
    $('editBodyFields').hidden = !schema;
    $('editBodyRequired').checked = Boolean(operation?.requestBody?.required);
    $('editRememberValues').checked = Boolean(operation?.['x-builder-remember-values']);
    $('editAuthType').value = auth.type || 'none';
    renderAuthEditorOptions(auth);
    if (schema) {
        Object.entries(schema.properties || {}).forEach(([name, property]) => {
            $('editProperties').insertAdjacentHTML('beforeend', propertyEditor({
                name,
                type: property.type || 'string',
                description: property.description || '',
                required: (schema.required || []).includes(name)
            }));
        });
    }
    Object.entries(operation?.responses || {}).forEach(([status, response]) => {
        $('editResponses').insertAdjacentHTML('beforeend', responseEditor(status, response.description));
    });
    if (!$('editResponses').children.length) $('editResponses').insertAdjacentHTML('beforeend', responseEditor('200', 'Requisição realizada com sucesso.'));

    $('editBodyEnabled').addEventListener('change', () => $('editBodyFields').hidden = !$('editBodyEnabled').checked);
    $('editAuthType').addEventListener('change', () => {
        editorAuth = {
            type: $('editAuthType').value,
            name: $('editApiKeyName')?.value || editorAuth.name || 'X-API-Key',
            in: $('editApiKeyIn')?.value || editorAuth.in || 'header'
        };
        renderAuthEditorOptions(editorAuth);
    });
    $('closeEditor')?.addEventListener('click', () => executeRoute(path, method));
    $('addEditParameter').addEventListener('click', () => $('editParameters').insertAdjacentHTML('beforeend', parameterEditor()));
    $('addEditProperty').addEventListener('click', () => $('editProperties').insertAdjacentHTML('beforeend', propertyEditor()));
    $('addEditResponse').addEventListener('click', () => $('editResponses').insertAdjacentHTML('beforeend', responseEditor()));
    wireRemoveButtons();
    $('editForm').addEventListener('submit', saveEditor);
    $('deleteRoute')?.addEventListener('click', deleteRoute);
}

function renderAuthEditorOptions(auth) {
    const options = $('editAuthOptions');
    if (auth.type === 'bearer') {
        options.innerHTML = '<p class="auth-help">Usa o token Bearer informado no cartão acima durante esta sessão.</p>';
    } else if (auth.type === 'basic') {
        options.innerHTML = '<p class="auth-help">Usuário e senha serão solicitados ao executar esta rota.</p>';
    } else if (auth.type === 'apiKey') {
        options.innerHTML = `
            <div class="editor-grid api-key-options">
                <div class="execution-field"><label for="editApiKeyName">Nome da chave</label><input id="editApiKeyName" value="${esc(auth.name || 'X-API-Key')}" required></div>
                <div class="execution-field"><label for="editApiKeyIn">Enviar em</label>
                    <select id="editApiKeyIn">
                        <option value="header" ${auth.in !== 'query' ? 'selected' : ''}>Header</option>
                        <option value="query" ${auth.in === 'query' ? 'selected' : ''}>Query parameter</option>
                    </select>
                </div>
            </div>
            <p class="auth-help">O valor da chave será solicitado durante a execução e não será gravado no YAML.</p>`;
    } else {
        options.replaceChildren();
    }
}

function authConfigFromEditor() {
    const type = $('editAuthType').value;
    if (type !== 'apiKey') return { type };
    return {
        type,
        name: $('editApiKeyName').value.trim(),
        in: $('editApiKeyIn').value
    };
}

function parameterEditor(parameter = {}) {
    return `<div class="subrow editor-row">
        <input class="p-name" value="${esc(parameter.name || '')}" placeholder="Nome">
        <select class="p-in">${['query','path','header','cookie'].map((item) => `<option ${item === (parameter.in || 'query') ? 'selected' : ''}>${item}</option>`).join('')}</select>
        <select class="p-type">${['string','integer','number','boolean','object','array'].map((item) => `<option ${item === (parameter.schema?.type || 'string') ? 'selected' : ''}>${item}</option>`).join('')}</select>
        <label class="check"><input class="p-required" type="checkbox" ${parameter.required ? 'checked' : ''}> Obrigatório</label>
        <button type="button" class="danger remove-row">Remover</button>
    </div>`;
}

function propertyEditor(property = {}) {
    return `<div class="subrow editor-row">
        <input class="prop-name" value="${esc(property.name || '')}" placeholder="Nome">
        <select class="prop-type">${['string','integer','number','boolean','object','array'].map((item) => `<option ${item === (property.type || 'string') ? 'selected' : ''}>${item}</option>`).join('')}</select>
        <input class="prop-description" value="${esc(property.description || '')}" placeholder="Descrição">
        <label class="check"><input class="prop-required" type="checkbox" ${property.required ? 'checked' : ''}> Obrigatório</label>
        <button type="button" class="danger remove-row">Remover</button>
    </div>`;
}

function responseEditor(status = '200', description = 'Sucesso') {
    return `<div class="subrow response editor-row">
        <input class="r-status" value="${esc(status)}" placeholder="Status">
        <input class="r-description" value="${esc(description)}" placeholder="Descrição">
        <button type="button" class="danger remove-row">Remover</button>
    </div>`;
}

function wireRemoveButtons() {
    document.querySelectorAll('.remove-row').forEach((button) => {
        button.addEventListener('click', () => button.closest('.editor-row').remove());
    });
}

async function saveEditor(event) {
    event.preventDefault();
    const payload = {
        method: $('editMethod').value.toLowerCase(),
        path: $('editPath').value.trim(),
        summary: $('editSummary').value.trim(),
        description: $('editDescription').value.trim(),
        tag: $('editTag').value.trim() || 'Geral',
        rememberValues: $('editRememberValues').checked,
        auth: authConfigFromEditor(),
        parameters: [...$('editParameters').querySelectorAll('.editor-row')].map((row) => ({
            name: row.querySelector('.p-name').value.trim(),
            in: row.querySelector('.p-in').value,
            type: row.querySelector('.p-type').value,
            required: row.querySelector('.p-required').checked
        })).filter((parameter) => parameter.name),
        requestBody: {
            enabled: $('editBodyEnabled').checked,
            required: $('editBodyRequired').checked,
            properties: [...$('editProperties').querySelectorAll('.editor-row')].map((row) => ({
                name: row.querySelector('.prop-name').value.trim(),
                type: row.querySelector('.prop-type').value,
                description: row.querySelector('.prop-description').value.trim(),
                required: row.querySelector('.prop-required').checked
            })).filter((property) => property.name)
        },
        responses: [...$('editResponses').querySelectorAll('.editor-row')].map((row) => ({
            status: row.querySelector('.r-status').value.trim(),
            description: row.querySelector('.r-description').value.trim()
        }))
    };
    if (editing) {
        payload.oldPath = editing.oldPath;
        payload.oldMethod = editing.oldMethod;
    }
    try {
        const response = await fetch('/builder/api/endpoint', {
            method: editing ? 'PUT' : 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload)
        });
        const result = await response.json();
        if (!response.ok) throw new Error(result.message);
        $('editStatus').textContent = result.message;
        if (editing && (editing.oldPath !== payload.path || editing.oldMethod !== payload.method)) {
            setRememberValues(editing.oldPath, editing.oldMethod, false);
        }
        setRememberValues(payload.path, payload.method, payload.rememberValues);
        await refreshEndpoints();
        editing = null;
        executeRoute(payload.path, payload.method.toUpperCase());
    } catch (error) {
        $('editStatus').textContent = error.message;
    }
}

async function deleteRoute() {
    if (!editing || !confirm(`Excluir ${editing.oldMethod.toUpperCase()} ${editing.oldPath}?`)) return;
    try {
        const response = await fetch(`/builder/api/endpoint?path=${encodeURIComponent(editing.oldPath)}&method=${encodeURIComponent(editing.oldMethod)}`, { method: 'DELETE' });
        const result = await response.json();
        if (!response.ok) throw new Error(result.message);
        clearRouteValues(editing.oldPath, editing.oldMethod);
        editing = null;
        activeRoute = null;
        currentOperation = null;
        currentAuth = { type: 'none' };
        $('workspace').innerHTML = '<div class="workspace-card empty-workspace"><h2>Rota excluída</h2><p>Selecione outra operação na lista.</p></div>';
        await refreshEndpoints();
    } catch (error) {
        $('editStatus').textContent = error.message;
    }
}

async function initialize() {
    const sessionResponse = await fetch('/builder/api/session');
    if (!sessionResponse.ok) throw new Error('Não foi possível iniciar a sessão do Builder.');
    serverSessionId = (await sessionResponse.json()).id;

    const response = await fetch('/builder/api/environments');
    if (!response.ok) throw new Error('Não foi possível carregar os ambientes da API.');
    environments = await response.json();
    if (!environments.length) environments = [{ url: location.origin, description: 'Ambiente atual' }];

    const savedEnvironment = localStorage.getItem(STORE.environment);
    selectedEnvironment = environments.some((item) => item.url === savedEnvironment)
        ? savedEnvironment
        : environments[0].url;

    renderEnvironmentOptions();
    $('environmentSelect').addEventListener('change', () => {
        selectedEnvironment = $('environmentSelect').value;
        localStorage.setItem(STORE.environment, selectedEnvironment);
        updateTopAuth();
        if (activeRoute) executeRoute(activeRoute.path, activeRoute.method);
    });
    $('editEnvironments').addEventListener('click', () => {
        if ($('environmentManager').hidden) openEnvironmentManager();
        else closeEnvironmentManager();
    });
    $('closeEnvironmentManager').addEventListener('click', closeEnvironmentManager);
    $('addEnvironment').addEventListener('click', () => {
        environmentDraft.push({ description: '', url: '' });
        renderEnvironmentRows();
        $(`environmentUrl${environmentDraft.length - 1}`).focus();
    });
    $('environmentRows').addEventListener('click', (event) => {
        const button = event.target.closest('.remove-environment');
        if (!button || environmentDraft.length <= 1) return;
        environmentDraft.splice(Number(button.dataset.index), 1);
        renderEnvironmentRows();
    });
    $('environmentForm').addEventListener('submit', saveEnvironments);

    $('routeSearch').addEventListener('input', renderRoutes);
    $('refreshRoutes').addEventListener('click', refreshEndpoints);
    $('newRoute').addEventListener('click', () => {
        activeRoute = null;
        editing = null;
        currentOperation = null;
        renderRoutes();
        currentAuth = { type: 'none' };
        renderEditor({}, '', '', currentAuth);
    });
    $('clearToken').addEventListener('click', () => {
        setToken('');
        renderRoutes();
        if (activeRoute) executeRoute(activeRoute.path, activeRoute.method);
    });
    $('tokenInput').addEventListener('input', () => setToken($('tokenInput').value));

    $('tokenInput').value = getToken();
    updateTopAuth();
    await refreshEndpoints();
    window.setInterval(checkServerSession, 5000);
}

async function checkServerSession() {
    try {
        const response = await fetch('/builder/api/session', { cache: 'no-store' });
        if (!response.ok) return;
        const session = await response.json();
        if (serverSessionId && session.id !== serverSessionId) {
            sessionTokens = Object.create(null);
            serverSessionId = session.id;
            $('tokenInput').value = '';
            updateTopAuth();
            if (activeRoute) executeRoute(activeRoute.path, activeRoute.method);
        }
    } catch (error) {
        console.warn('Não foi possível verificar a sessão do servidor.', error);
    }
}

initialize().catch((error) => {
    $('endpointList').innerHTML = `<span class="empty-state">${esc(error.message)}</span>`;
});
