const $ = (id) => document.getElementById(id);

const STORE = {
    order: '2j-builder-order-v1',
    variables: '2j-builder-variables-v1',
    environment: '2j-builder-environment-v1',
    sidebarCollapsed: '2j-builder-sidebar-collapsed-v1',
    exampleCollapsed: '2j-builder-example-collapsed-v1'
};

localStorage.removeItem('2j-builder-tokens-v1');
localStorage.removeItem('2j-builder-auth-token-v1');

let allEndpoints = [];
let environments = [];
let environmentDraft = [];
let selectedEnvironment = '';
let serverSessionId = '';
let authUser = null;
let csrfToken = '';
let activeRoute = null;
let editing = null;
let currentOperation = null;
let currentAuth = { type: 'none' };
let savedOrder = readJson(STORE.order, {});
let variables = {};
let sessionTokens = Object.create(null);
let runtimeVariables = Object.create(null);
let collapsedGroups = new Set();
let activeDrag = null;
let exampleCollapsed = localStorage.getItem(STORE.exampleCollapsed) === 'true';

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

function variableStorageKey() {
    return `${STORE.variables}:${authUser?.username || 'anonymous'}`;
}

async function apiFetch(url, options = {}) {
    const headers = new Headers(options.headers || {});
    const method = String(options.method || 'GET').toUpperCase();
    if (!['GET', 'HEAD', 'OPTIONS'].includes(method) && csrfToken) {
        headers.set('X-CSRF-Token', csrfToken);
    }
    const response = await fetch(url, { ...options, headers, credentials: 'same-origin' });
    if (response.status === 401 && authUser) window.location.reload();
    return response;
}

function canEditRoutes() {
    return Boolean(authUser?.isAdmin || authUser?.canEdit);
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

function panelIcon(direction) {
    const chevrons = direction === 'right'
        ? 'M2 5l6 7-6 7 M9 5l6 7-6 7 M16 5l6 7-6 7'
        : 'M8 5l-6 7 6 7 M15 5l-6 7 6 7 M22 5l-6 7 6 7';
    return `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${chevrons}"></path></svg>`;
}

function syncExamplePanelState() {
    const expanded = !exampleCollapsed;
    document.querySelectorAll('.execution-layout').forEach((layout) => {
        layout.classList.toggle('example-collapsed', exampleCollapsed);
    });
    document.querySelectorAll('[data-action="toggle-example"]').forEach((button) => {
        const label = expanded ? 'Ocultar exemplo dos parâmetros' : 'Mostrar exemplo dos parâmetros';
        button.setAttribute('aria-expanded', String(expanded));
        button.setAttribute('aria-label', label);
        button.title = label;
        button.innerHTML = panelIcon(expanded ? 'right' : 'left');
    });
}

function wireExamplePanelToggles() {
    document.querySelectorAll('[data-action="toggle-example"]').forEach((button) => {
        button.addEventListener('click', () => {
            exampleCollapsed = !exampleCollapsed;
            localStorage.setItem(STORE.exampleCollapsed, String(exampleCollapsed));
            syncExamplePanelState();
        });
    });
    syncExamplePanelState();
}

function wireRouteTabs() {
    const tabs = $('executionTabs');
    if (!tabs) return;
    tabs.addEventListener('click', (event) => {
        const button = event.target.closest('[data-route-tab]');
        if (!button) return;
        const selectedTab = button.dataset.routeTab;
        tabs.querySelectorAll('[data-route-tab]').forEach((tab) => {
            const selected = tab === button;
            tab.setAttribute('aria-selected', String(selected));
            tab.tabIndex = selected ? 0 : -1;
        });
        $('runForm').querySelectorAll('[data-route-panel]').forEach((panel) => {
            panel.hidden = panel.dataset.routePanel !== selectedTab;
        });
    });
    tabs.addEventListener('keydown', (event) => {
        if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
        const buttons = [...tabs.querySelectorAll('[data-route-tab]:not(:disabled)')];
        const current = buttons.indexOf(document.activeElement);
        if (current < 0) return;
        event.preventDefault();
        const next = event.key === 'Home'
            ? 0
            : event.key === 'End'
                ? buttons.length - 1
                : (current + (event.key === 'ArrowRight' ? 1 : -1) + buttons.length) % buttons.length;
        buttons[next].focus();
        buttons[next].click();
    });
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
        saveJson(variableStorageKey(), variables);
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
    saveJson(variableStorageKey(), variables);
}

function clearRouteValues(path, method) {
    const suffix = `|${routeKey(path, method)}`;
    Object.keys(variables).filter((key) => key.endsWith(suffix)).forEach((key) => delete variables[key]);
    Object.keys(runtimeVariables).filter((key) => key.endsWith(suffix)).forEach((key) => delete runtimeVariables[key]);
    saveJson(variableStorageKey(), variables);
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
            ? '<span class="auth-dot"></span><strong>Token informado</strong>'
            : '<span class="auth-dot empty"></span><strong>Sem token</strong>';
    }
}

function setSettingsMenuOpen(open) {
    const button = $('settingsMenuToggle');
    const menu = $('settingsMenu');
    menu.hidden = !open;
    button.setAttribute('aria-expanded', String(open));
    button.setAttribute('aria-label', open ? 'Fechar menu de configurações' : 'Abrir menu de configurações');
    button.title = open ? 'Fechar menu de configurações' : 'Configurações';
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
    $('userManager').hidden = true;
    $('environmentManager').hidden = false;
    $('appContent').classList.add('manager-open');
    document.body.classList.remove('route-active');
    $('editEnvironments').setAttribute('aria-expanded', 'true');
    $('editEnvironments').textContent = 'Fechar ambientes';
}

function closeEnvironmentManager() {
    $('environmentManager').hidden = true;
    $('appContent').classList.remove('manager-open');
    $('editEnvironments').setAttribute('aria-expanded', 'false');
    $('editEnvironments').textContent = 'Editar ambientes';
    if (activeRoute && !editing) document.body.classList.add('route-active');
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
        const response = await apiFetch('/builder/api/environments', {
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

function compareGroupOrder(a, b, pinnedGroups) {
    const pinnedA = pinnedGroups.indexOf(a);
    const pinnedB = pinnedGroups.indexOf(b);
    if (pinnedA !== -1 || pinnedB !== -1) {
        if (pinnedA === -1) return 1;
        if (pinnedB === -1) return -1;
        return pinnedA - pinnedB;
    }
    return (savedOrder[`@group:${a}`] ?? 99999) - (savedOrder[`@group:${b}`] ?? 99999)
        || a.localeCompare(b);
}

async function refreshEndpoints() {
    try {
        const response = await apiFetch('/builder/api/endpoints');
        if (!response.ok) throw new Error('Falha ao listar endpoints');
        allEndpoints = await response.json();
        renderRoutes();
    } catch (error) {
        $('endpointList').innerHTML = `<span class="empty-state">${esc(error.message)}</span>`;
    }
}

function renderRoutes() {
    const pinnedGroups = ['Configurações', 'Login'];
    const isPinnedGroup = (name) => pinnedGroups.includes(name);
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

    const names = Object.keys(groups).sort((a, b) => compareGroupOrder(a, b, pinnedGroups));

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

    $('endpointList').innerHTML = names.length ? names.map((name) => {
        const items = groups[name];
        const closed = collapsedGroups.has(name);
        return `<section class="route-group">
            <div class="route-group-head">
                <button type="button" class="route-group-toggle" data-action="toggle-group" data-group="${esc(name)}">
                    <svg class="group-folder-icon" viewBox="0 0 24 24" aria-hidden="true">
                        <path d="M3.5 7.25A2.25 2.25 0 0 1 5.75 5h4.1l2 2h6.4a2.25 2.25 0 0 1 2.25 2.25v7.5A2.25 2.25 0 0 1 18.25 19h-12A2.75 2.75 0 0 1 3.5 16.25z"></path>
                    </svg>
                    <strong>${esc(name)}</strong>
                    <span class="route-count">${items.length}</span>
                </button>
                <span class="drag-handle group-drag-handle ${isPinnedGroup(name) ? 'pinned' : ''}"
                    draggable="${!isPinnedGroup(name)}" data-group="${esc(name)}"
                    title="${isPinnedGroup(name) ? 'Grupo fixado no início' : 'Arraste para reordenar o grupo'}"
                    aria-label="${isPinnedGroup(name) ? 'Grupo fixado no início' : 'Arraste para reordenar o grupo'}">⠿</span>
            </div>
            ${closed ? '' : `<div class="route-items">${items.map((endpoint) => `
                <div class="route-item ${activeRoute?.path === endpoint.path && activeRoute?.method === endpoint.method ? 'active' : ''}"
                    data-path="${esc(endpoint.path)}" data-method="${esc(endpoint.method)}" tabindex="0">
                    <span class="drag-handle route-drag-handle" draggable="true" data-path="${esc(endpoint.path)}"
                        data-method="${esc(endpoint.method)}" data-group="${esc(name)}"
                        title="Arraste para reordenar a rota" aria-label="Arraste para reordenar a rota">⠿</span>
                    <span class="method ${esc(endpoint.method)}">${esc(endpoint.method)}</span>
                    <div class="route-info">
                        <strong>${esc(endpoint.summary || 'Operação sem nome')}</strong>
                    </div>
                </div>`).join('')}</div>`}
        </section>`;
    }).join('') : '<span class="empty-state">Nenhuma rota encontrada.</span>';

    const endpointList = $('endpointList');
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
        });
    });

    const clearDropMarkers = () => endpointList.querySelectorAll('.drop-before, .drop-after, .dragging')
        .forEach((element) => element.classList.remove('drop-before', 'drop-after', 'dragging'));
    const readDragData = () => activeDrag;

    endpointList.querySelectorAll('.group-drag-handle').forEach((handle) => {
        handle.addEventListener('dragstart', (event) => {
            if (isPinnedGroup(handle.dataset.group)) {
                event.preventDefault();
                return;
            }
            activeDrag = { type: 'group', group: handle.dataset.group };
            event.dataTransfer.effectAllowed = 'move';
            event.dataTransfer.setData('text/plain', JSON.stringify(activeDrag));
            handle.closest('.route-group').classList.add('dragging');
        });
        handle.addEventListener('dragend', () => {
            activeDrag = null;
            clearDropMarkers();
        });
        handle.addEventListener('click', (event) => event.stopPropagation());
    });

    endpointList.querySelectorAll('.route-group').forEach((groupElement) => {
        groupElement.addEventListener('dragover', (event) => {
            const data = readDragData();
            if (data?.type !== 'group' || data.group === groupElement.querySelector('.route-group-toggle strong').textContent) return;
            event.preventDefault();
            event.dataTransfer.dropEffect = 'move';
            const rect = groupElement.getBoundingClientRect();
            groupElement.classList.toggle('drop-before', event.clientY < rect.top + rect.height / 2);
            groupElement.classList.toggle('drop-after', event.clientY >= rect.top + rect.height / 2);
        });
        groupElement.addEventListener('drop', (event) => {
            const data = readDragData();
            const target = groupElement.querySelector('.route-group-toggle strong').textContent;
            if (data?.type !== 'group' || data.group === target || isPinnedGroup(target)) return;
            event.preventDefault();
            event.stopPropagation();

            const orderedGroups = [...new Set(allEndpoints.map((endpoint) => endpoint.tag || 'Geral'))]
                .sort((a, b) => compareGroupOrder(a, b, pinnedGroups));
            const sourceIndex = orderedGroups.indexOf(data.group);
            const targetIndex = orderedGroups.indexOf(target);
            if (sourceIndex < 0 || targetIndex < 0) return;
            const [source] = orderedGroups.splice(sourceIndex, 1);
            const rect = groupElement.getBoundingClientRect();
            const insertIndex = orderedGroups.indexOf(target) + (event.clientY >= rect.top + rect.height / 2 ? 1 : 0);
            orderedGroups.splice(insertIndex, 0, source);
            orderedGroups.forEach((name, index) => {
                savedOrder[`@group:${name}`] = index;
            });
            saveJson(STORE.order, savedOrder);
            renderRoutes();
        });
    });

    endpointList.querySelectorAll('.route-drag-handle').forEach((handle) => {
        handle.addEventListener('dragstart', (event) => {
            event.stopPropagation();
            activeDrag = {
                type: 'route',
                id: endpointId({
                    tag: handle.dataset.group,
                    method: handle.dataset.method,
                    path: handle.dataset.path
                }),
                group: handle.dataset.group
            };
            event.dataTransfer.effectAllowed = 'move';
            event.dataTransfer.setData('text/plain', JSON.stringify(activeDrag));
            handle.closest('.route-item').classList.add('dragging');
        });
        handle.addEventListener('dragend', () => {
            activeDrag = null;
            clearDropMarkers();
        });
        handle.addEventListener('click', (event) => event.stopPropagation());
    });

    endpointList.querySelectorAll('.route-item').forEach((item) => {
        item.addEventListener('dragover', (event) => {
            const data = readDragData();
            if (data?.type !== 'route' || data.group !== item.closest('.route-group').querySelector('.route-group-toggle strong').textContent) return;
            event.preventDefault();
            event.stopPropagation();
            event.dataTransfer.dropEffect = 'move';
            const rect = item.getBoundingClientRect();
            item.classList.toggle('drop-before', event.clientY < rect.top + rect.height / 2);
            item.classList.toggle('drop-after', event.clientY >= rect.top + rect.height / 2);
        });
        item.addEventListener('drop', (event) => {
            const data = readDragData();
            const groupName = item.closest('.route-group').querySelector('.route-group-toggle strong').textContent;
            if (data?.type !== 'route' || data.group !== groupName) return;
            event.preventDefault();
            event.stopPropagation();

            const orderedItems = allEndpoints.filter((endpoint) => (endpoint.tag || 'Geral') === groupName)
                .sort((a, b) => (savedOrder[endpointId(a)] ?? 99999) - (savedOrder[endpointId(b)] ?? 99999)
                    || a.path.localeCompare(b.path) || a.method.localeCompare(b.method));
            const sourceIndex = orderedItems.findIndex((endpoint) => endpointId(endpoint) === data.id);
            const targetId = endpointId({
                tag: groupName,
                method: item.dataset.method,
                path: item.dataset.path
            });
            const targetIndex = orderedItems.findIndex((endpoint) => endpointId(endpoint) === targetId);
            if (sourceIndex < 0 || targetIndex < 0 || sourceIndex === targetIndex) return;

            const [source] = orderedItems.splice(sourceIndex, 1);
            const rect = item.getBoundingClientRect();
            const insertIndex = orderedItems.findIndex((endpoint) => endpointId(endpoint) === targetId)
                + (event.clientY >= rect.top + rect.height / 2 ? 1 : 0);
            orderedItems.splice(insertIndex, 0, source);
            orderedItems.forEach((endpoint, index) => {
                savedOrder[endpointId(endpoint)] = index;
            });
            saveJson(STORE.order, savedOrder);
            renderRoutes();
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
    const response = await apiFetch(`/builder/api/endpoint?path=${encodeURIComponent(path)}&method=${encodeURIComponent(method)}`);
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
        renderExecution(path, method, data.operation, currentAuth, data.docsHtml);
        renderRoutes();
    } catch (error) {
        document.body.classList.remove('route-active');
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

function renderExecution(path, method, operation, auth = { type: 'none' }, docsHtml = '') {
    document.body.classList.add('route-active');
    const variablesValues = getRouteVariables(path, method, operation);
    const jsonContent = jsonMedia(operation);
    const fields = operationFields(operation, auth);
    const headerFields = fields.filter((field) => field.location === 'header');
    const routeFields = fields.filter((field) => !['auth', 'header'].includes(field.location));
    const authFields = fields.filter((field) => field.location === 'auth');
    const bodyJson = requestBodyJson(operation, jsonContent, variablesValues['body:raw'], variablesValues);
    const example = String(operation['x-builder-example'] || '').trim() || buildRequestExample(path, method, operation);
    const docs = String(operation['x-builder-docs'] ?? operation.description ?? '');
    const docsPreview = docsHtml || '<p class="muted">Nenhuma documentação adicional para esta rota.</p>';
    const exampleToggle = `<button type="button" class="icon-button pane-toggle" data-action="toggle-example" aria-expanded="${!exampleCollapsed}" aria-label="${exampleCollapsed ? 'Mostrar exemplo dos parâmetros' : 'Ocultar exemplo dos parâmetros'}" title="${exampleCollapsed ? 'Mostrar exemplo dos parâmetros' : 'Ocultar exemplo dos parâmetros'}">${panelIcon(exampleCollapsed ? 'left' : 'right')}</button>`;
    const reopenExampleToggle = `<button type="button" class="icon-button pane-toggle example-reopen-toggle" data-action="toggle-example" aria-expanded="${!exampleCollapsed}" aria-label="Mostrar exemplo dos parâmetros" title="Mostrar exemplo dos parâmetros">${panelIcon('left')}</button>`;
    const authOptions = [
        '<option value="none">No Auth</option>',
        auth.type === 'apiKey' ? '<option value="apiKey">API Key</option>' : '<option disabled>API Key</option>',
        auth.type === 'basic' ? '<option value="basic">Basic Auth</option>' : '<option disabled>Basic Auth</option>',
        '<option value="bearer">Bearer Token</option>',
        '<option disabled>Digest Auth</option>',
        '<option disabled>Hawk Authentication</option>',
        '<option disabled>JWT Bearer</option>',
        '<option disabled>OAuth 1.0</option>',
        '<option disabled>OAuth 2.0</option>',
        '<option disabled>Akamai EdgeGrid</option>',
        '<option disabled>ASAP (Atlassian)</option>',
        '<option disabled>AWS Signature</option>',
        '<option disabled>NTLM Authentication</option>'
    ].join('');
    const bodyAllowed = !['GET', 'HEAD'].includes(method.toUpperCase());
    const authFieldsMarkup = authFields.map((field) => fieldInput(field.name, {
        ...field.metadata,
        title: field.name,
        required: field.required
    }, variablesValues[field.key] ?? '', field.key)).join('');
    const requestUrl = requestUrlForRoute(path, variablesValues['url:path']);
    let html = `
        <div class="execution-layout${exampleCollapsed ? ' example-collapsed' : ''}">
        <div class="execution-main">
        <div class="workspace-card execution-card">
            <div class="route-title-row">
                <div>
                    <h2 class="route-tab-title">${esc(operation.summary || 'Executar operação')}</h2>
                </div>
                <div class="execution-heading-actions">
                    ${canEditRoutes() ? '<button type="button" class="secondary" id="openEdit">Editar rota</button>' : ''}
                </div>
            </div>
            <div class="route-request-bar">
                <select class="request-method method ${esc(method)}" aria-label="Método HTTP" disabled>
                    <option>${esc(method)}</option>
                </select>
                <input id="requestUrl" class="request-url" aria-label="URL da rota; edite os parâmetros de caminho diretamente" title="Substitua {id} ou :id pelo valor desejado" value="${esc(requestUrl)}" spellcheck="false">
                <button type="submit" form="runForm" formnovalidate id="confirmRun">Enviar</button>
            </div>
            <div class="route-tabs" id="executionTabs" role="tablist" aria-label="Detalhes da rota">
                <button type="button" class="route-tab-button" role="tab" id="tab-docs" data-route-tab="docs" aria-controls="panel-docs" aria-selected="true">Docs</button>
                <button type="button" class="route-tab-button" role="tab" id="tab-params" data-route-tab="params" aria-controls="panel-params" aria-selected="false" tabindex="-1">Params</button>
                <button type="button" class="route-tab-button" role="tab" id="tab-authorization" data-route-tab="authorization" aria-controls="panel-authorization" aria-selected="false" tabindex="-1">Authorization</button>
                <button type="button" class="route-tab-button" role="tab" id="tab-headers" data-route-tab="headers" aria-controls="panel-headers" aria-selected="false" tabindex="-1">Headers${headerFields.length ? ` ${headerFields.length}` : ''}</button>
                <button type="button" class="route-tab-button" role="tab" id="tab-body" data-route-tab="body" aria-controls="panel-body" aria-selected="false" tabindex="-1" ${bodyAllowed ? '' : 'disabled'}>Body</button>
                ${reopenExampleToggle}
            </div>
            <form id="runForm" class="route-tab-content" novalidate>
                <section class="route-tab-panel" id="panel-docs" role="tabpanel" aria-labelledby="tab-docs" data-route-panel="docs">
                    <div class="markdown-body" id="routeDocsPreview">${docsPreview}</div>
                    ${authUser?.isAdmin ? `
                        <div class="route-doc-editor-panel" id="routeDocsEditorPanel" hidden>
                            <label for="routeDocsInput">Documentação em Markdown</label>
                            <textarea id="routeDocsInput" class="route-docs-editor" rows="8" placeholder="# Documentação da rota">${esc(docs)}</textarea>
                        </div>
                        <div class="route-doc-actions">
                            <button type="button" class="secondary" id="editRouteDocs">Editar Markdown</button>
                            <button type="button" class="secondary" id="saveRouteDocs" hidden>Salvar documentação</button>
                            <button type="button" class="secondary" id="cancelRouteDocs" hidden>Cancelar</button>
                            <span id="routeDocsStatus" class="muted" role="status" aria-live="polite"></span>
                        </div>
                    ` : ''}
                </section>
                <section class="route-tab-panel" id="panel-params" role="tabpanel" aria-labelledby="tab-params" data-route-panel="params" hidden>
                    <div class="execution-grid" id="runFields">`;
    routeFields.forEach((field) => {
        const metadata = {
            ...field.metadata,
            title: field.name,
            description: field.location === 'body' ? field.metadata.description || '' : field.location,
            required: field.required
        };
        html += fieldInput(field.name, metadata, variablesValues[field.key] ?? '', field.key);
    });
    html += `</div>${routeFields.length ? '' : '<p class="muted">Esta rota não possui parâmetros configurados.</p>'}
                </section>
                <section class="route-tab-panel authorization-panel" id="panel-authorization" role="tabpanel" aria-labelledby="tab-authorization" data-route-panel="authorization" hidden>
                    <div class="execution-field auth-type-field">
                        <label for="runAuthType">Auth type</label>
                        <select id="runAuthType">${authOptions}</select>
                    </div>
                    <div id="bearerAuthFields" ${auth.type === 'bearer' ? '' : 'hidden'}>
                        <div class="token-input-row">
                            <input id="tokenInput" type="password" autocomplete="off" placeholder="Cole apenas o token (sem 'Bearer ')">
                            <button type="button" class="secondary" id="clearToken">Limpar token</button>
                        </div>
                        <span id="tokenCardStatus" class="token-card-status"></span>
                    </div>
                    <div id="configuredAuthFields" ${['basic', 'apiKey'].includes(auth.type) ? '' : 'hidden'}>${authFieldsMarkup}</div>
                    <p id="noAuthMessage" class="muted" ${auth.type === 'none' ? '' : 'hidden'}>Esta requisição não envia autenticação.</p>
                </section>
                <section class="route-tab-panel" id="panel-headers" role="tabpanel" aria-labelledby="tab-headers" data-route-panel="headers" hidden>
                    <div class="execution-grid" id="runHeaderFields">`;
    headerFields.forEach((field) => {
        const metadata = {
            ...field.metadata,
            title: field.name,
            description: field.metadata.description || 'header',
            required: field.required
        };
        html += fieldInput(field.name, metadata, variablesValues[field.key] ?? '', field.key);
    });
    html += `</div>${headerFields.length ? '' : '<p class="muted">Esta rota não possui headers configurados.</p>'}
                </section>
                <section class="route-tab-panel" id="panel-body" role="tabpanel" aria-labelledby="tab-body" data-route-panel="body" hidden>
                    <div class="execution-field body-json-field">
                        <div class="body-json-toolbar">
                            <label for="runBodyJson">JSON</label>
                            <button type="button" class="secondary compact" id="openBodyJsonEditor">Abrir editor</button>
                        </div>
                        <div class="json-code-editor">
                            <pre class="json-code-highlight" id="runBodyJsonHighlight" aria-hidden="true"><code></code></pre>
                            <textarea id="runBodyJson" class="body-json-input json-code-input" aria-label="JSON do corpo da requisição" spellcheck="false" autocapitalize="off">${esc(bodyJson)}</textarea>
                        </div>
                    </div>
                    <dialog id="bodyJsonDialog" class="json-editor-dialog" aria-labelledby="bodyJsonDialogTitle">
                        <div class="json-editor-dialog-content">
                            <div class="json-editor-dialog-heading">
                                <h2 id="bodyJsonDialogTitle">Editar JSON</h2>
                                <button type="button" class="icon-button" data-dialog-close aria-label="Fechar editor" title="Fechar">×</button>
                            </div>
                            <div class="json-code-editor">
                                <pre class="json-code-highlight" id="runBodyJsonDialogHighlight" aria-hidden="true"><code></code></pre>
                                <textarea id="runBodyJsonDialog" class="body-json-input json-code-input" aria-label="Editor ampliado do JSON" spellcheck="false" autocapitalize="off"></textarea>
                            </div>
                            <div class="json-editor-dialog-actions">
                                <button type="button" class="secondary" data-dialog-close>Cancelar</button>
                                <button type="button" class="primary" id="applyBodyJsonDialog">Aplicar JSON</button>
                            </div>
                        </div>
                    </dialog>
                </section>
            </form>
        </div>
        <section class="response-panel" id="runResult" hidden>
            <div class="response-heading">
                <strong>Resposta da rota</strong>
                <div class="response-heading-actions">
                    <span id="responseStatus">Aguardando execução</span>
                    <button type="button" class="secondary compact" id="openResponseDialog">Ampliar</button>
                </div>
            </div>
            <pre id="responseBody" class="json-code-view"><code>Execute a rota para visualizar o retorno.</code></pre>
        </section>
        <dialog id="responseDialog" class="json-editor-dialog" aria-labelledby="responseDialogTitle">
            <div class="json-editor-dialog-content">
                <div class="json-editor-dialog-heading">
                    <h2 id="responseDialogTitle">Resposta da rota</h2>
                    <button type="button" class="icon-button" data-dialog-close aria-label="Fechar visualização" title="Fechar">×</button>
                </div>
                <pre id="responseDialogBody" class="json-code-view"><code></code></pre>
                <div class="json-editor-dialog-actions">
                    <button type="button" class="secondary" data-dialog-close>Fechar</button>
                </div>
            </div>
        </dialog>
        </div>
        <aside class="request-example-panel">
            <div class="request-example-heading">
                ${exampleToggle}
                <h2>Exemplo dos parâmetros</h2>
                <button type="button" class="secondary compact" id="openRequestExampleDialog">${authUser?.isAdmin ? 'Abrir editor' : 'Ampliar'}</button>
            </div>
            <p>Formato para enviar a URL, headers e body.</p>
            ${authUser?.isAdmin ? `
                <div class="json-code-editor request-example-code-editor">
                    <pre class="json-code-highlight" id="requestExampleHighlight" aria-hidden="true"><code></code></pre>
                    <textarea id="requestExampleInput" class="request-example-editor json-code-input" aria-label="Exemplo da requisição">${esc(operation['x-builder-example'] || example)}</textarea>
                </div>
                <div class="request-example-actions">
                    <button type="button" class="secondary" id="saveRequestExample">Salvar exemplo</button>
                    <span id="requestExampleStatus" class="muted" role="status" aria-live="polite"></span>
                </div>
            ` : `
            <pre id="requestExamplePreview" class="json-code-view"><code></code></pre>
            `}
            <dialog id="requestExampleDialog" class="json-editor-dialog" aria-labelledby="requestExampleDialogTitle">
                <div class="json-editor-dialog-content">
                    <div class="json-editor-dialog-heading">
                        <h2 id="requestExampleDialogTitle">${authUser?.isAdmin ? 'Editar exemplo da requisição' : 'Exemplo da requisição'}</h2>
                        <button type="button" class="icon-button" data-dialog-close aria-label="Fechar editor" title="Fechar">×</button>
                    </div>
                    ${authUser?.isAdmin ? `
                        <div class="json-code-editor request-example-code-editor">
                            <pre class="json-code-highlight" id="requestExampleDialogHighlight" aria-hidden="true"><code></code></pre>
                            <textarea id="requestExampleDialogInput" class="request-example-editor json-code-input" aria-label="Editor ampliado do exemplo"></textarea>
                        </div>
                        <div class="json-editor-dialog-actions">
                            <button type="button" class="secondary" data-dialog-close>Cancelar</button>
                            <button type="button" class="primary" id="applyRequestExampleDialog">Aplicar</button>
                        </div>
                    ` : `
                        <pre id="requestExampleDialogPreview" class="json-code-view"><code></code></pre>
                        <div class="json-editor-dialog-actions">
                            <button type="button" class="secondary" data-dialog-close>Fechar</button>
                        </div>
                    `}
                </div>
            </dialog>
        </aside>
        </div>`;
    $('workspace').innerHTML = html;
    wireExamplePanelToggles();
    wireRouteTabs();
    $('runAuthType').value = auth.type;
    $('runAuthType').addEventListener('change', () => {
        const type = $('runAuthType').value;
        $('bearerAuthFields').hidden = type !== 'bearer';
        $('configuredAuthFields').hidden = type !== auth.type || !['basic', 'apiKey'].includes(auth.type);
        $('noAuthMessage').hidden = type !== 'none';
    });
    $('tokenInput').value = getToken();
    updateTopAuth();
    $('tokenInput').addEventListener('input', () => setToken($('tokenInput').value));
    $('clearToken').addEventListener('click', () => setToken(''));

    $('runForm').querySelectorAll('[data-value-key]').forEach((input) => {
        const updateValue = () => {
            const value = input.type === 'checkbox' ? (input.checked ? 'true' : '') : input.value;
            setRouteVariable(path, method, input.dataset.valueKey, value, operation);
        };
        input.addEventListener('input', updateValue);
        input.addEventListener('change', updateValue);
    });
    $('runBodyJson').addEventListener('input', () => {
        setRouteVariable(path, method, 'body:raw', $('runBodyJson').value, operation);
    });
    wireJsonIndent($('runBodyJson'));
    wireJsonIndent($('runBodyJsonDialog'));
    wireJsonHighlight($('runBodyJson'), $('runBodyJsonHighlight'));
    wireJsonHighlight($('runBodyJsonDialog'), $('runBodyJsonDialogHighlight'));
    wireJsonEditorDialog($('openBodyJsonEditor'), $('bodyJsonDialog'), $('runBodyJson'), $('runBodyJsonDialog'), $('applyBodyJsonDialog'));
    renderCodeView($('responseBody'), 'Execute a rota para visualizar o retorno.');
    wireCodeViewDialog($('openResponseDialog'), $('responseDialog'), $('responseBody'), $('responseDialogBody'));
    if (authUser?.isAdmin) {
        wireJsonIndent($('requestExampleInput'));
        wireJsonIndent($('requestExampleDialogInput'));
        wireJsonHighlight($('requestExampleInput'), $('requestExampleHighlight'));
        wireJsonHighlight($('requestExampleDialogInput'), $('requestExampleDialogHighlight'));
        wireJsonEditorDialog(
            $('openRequestExampleDialog'),
            $('requestExampleDialog'),
            $('requestExampleInput'),
            $('requestExampleDialogInput'),
            $('applyRequestExampleDialog')
        );
    } else {
        renderCodeView($('requestExamplePreview'), example);
        wireCodeViewDialog(
            $('openRequestExampleDialog'),
            $('requestExampleDialog'),
            $('requestExamplePreview'),
            $('requestExampleDialogPreview')
        );
    }

    $('openEdit')?.addEventListener('click', () => openEditor(path, method));
    $('runForm').addEventListener('submit', (event) => executeRequest(event, path, method, operation, fields, auth));
    $('editRouteDocs')?.addEventListener('click', () => setDocsEditorMode(true));
    $('cancelRouteDocs')?.addEventListener('click', () => {
        $('routeDocsInput').value = String(currentOperation['x-builder-docs'] ?? currentOperation.description ?? '');
        $('routeDocsStatus').textContent = '';
        setDocsEditorMode(false);
    });
    $('saveRouteDocs')?.addEventListener('click', () => saveRouteDocs(path, method));
    $('saveRequestExample')?.addEventListener('click', () => saveRequestExample(path, method));
}

function requestUrlForRoute(path, rememberedPath = '') {
    const url = new URL(selectedEnvironment || location.origin);
    if (rememberedPath) {
        const rememberedUrl = new URL(rememberedPath, url.origin);
        if (rememberedUrl.origin === url.origin) {
            url.pathname = rememberedUrl.pathname;
            url.search = rememberedUrl.search;
            return url.href.replace(/%7B/gi, '{').replace(/%7D/gi, '}');
        }
    }
    const basePath = url.pathname.replace(/\/+$/, '');
    url.pathname = `${basePath}/${String(path).replace(/^\/+/, '')}`;
    return url.href.replace(/%7B/gi, '{').replace(/%7D/gi, '}');
}

function setDocsEditorMode(isEditing) {
    $('routeDocsPreview').hidden = isEditing;
    $('routeDocsEditorPanel').hidden = !isEditing;
    $('editRouteDocs').hidden = isEditing;
    $('saveRouteDocs').hidden = !isEditing;
    $('cancelRouteDocs').hidden = !isEditing;
}

function wireJsonIndent(textarea) {
    textarea.addEventListener('keydown', (event) => {
        if (event.key !== 'Tab') return;
        event.preventDefault();

        const { selectionStart, selectionEnd, value } = textarea;
        if (event.shiftKey && selectionStart === selectionEnd) {
            const lineStart = value.lastIndexOf('\n', selectionStart - 1) + 1;
            const indent = value.slice(lineStart, selectionStart).match(/^ {1,2}/)?.[0];
            if (!indent) return;
            const caret = selectionStart - indent.length;
            textarea.setRangeText('', lineStart, lineStart + indent.length, 'preserve');
            textarea.setSelectionRange(caret, caret);
        } else if (selectionStart === selectionEnd) {
            textarea.setRangeText('  ', selectionStart, selectionEnd, 'end');
        } else {
            const selectedText = value.slice(selectionStart, selectionEnd);
            const replacement = event.shiftKey
                ? selectedText.replace(/^ {1,2}/gm, '')
                : selectedText.replace(/^/gm, '  ');
            textarea.setRangeText(replacement, selectionStart, selectionEnd, 'select');
        }

        textarea.dispatchEvent(new Event('input', { bubbles: true }));
    });
}

function wireJsonHighlight(textarea, highlight) {
    const code = highlight.querySelector('code');
    const render = () => {
        code.innerHTML = highlightJson(textarea.value)
            + (textarea.value.endsWith('\n') ? ' ' : '');
        highlight.scrollTop = textarea.scrollTop;
        highlight.scrollLeft = textarea.scrollLeft;
    };
    textarea.addEventListener('input', render);
    textarea.addEventListener('scroll', () => {
        highlight.scrollTop = textarea.scrollTop;
        highlight.scrollLeft = textarea.scrollLeft;
    });
    render();
}

function renderCodeView(pre, value) {
    const text = String(value ?? '');
    const code = pre.querySelector('code');
    code.innerHTML = highlightJson(text) + (text.endsWith('\n') ? ' ' : '');
}

function wireJsonEditorDialog(openButton, dialog, source, editor, applyButton) {
    openButton.addEventListener('click', () => {
        editor.value = source.value;
        editor.scrollTop = 0;
        editor.dispatchEvent(new Event('input', { bubbles: true }));
        dialog.showModal();
        editor.focus();
    });
    wireDialogCloseButtons(dialog);
    applyButton.addEventListener('click', () => {
        source.value = editor.value;
        source.dispatchEvent(new Event('input', { bubbles: true }));
        dialog.close();
    });
}

function wireDialogCloseButtons(dialog) {
    dialog.querySelectorAll('[data-dialog-close]').forEach((button) => {
        button.addEventListener('click', () => dialog.close());
    });
}

function wireCodeViewDialog(openButton, dialog, source, preview) {
    openButton.addEventListener('click', () => {
        renderCodeView(preview, source.textContent);
        dialog.showModal();
    });
    wireDialogCloseButtons(dialog);
}

function highlightJson(value) {
    const tokens = /"(?:\\.|[^"\\])*"(?=\s*:)|"(?:\\.|[^"\\])*"|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?|\b(?:true|false|null)\b|[{}\[\],:]/g;
    let highlighted = '';
    let lastIndex = 0;

    for (const match of value.matchAll(tokens)) {
        const token = match[0];
        const index = match.index;
        highlighted += esc(value.slice(lastIndex, index));

        const type = token.startsWith('"')
            ? /^\s*:/.test(value.slice(index + token.length)) ? 'key' : 'string'
            : token === 'true' || token === 'false' ? 'boolean'
                : token === 'null' ? 'null'
                    : /^-?\d/.test(token) ? 'number' : 'punctuation';
        highlighted += `<span class="json-token-${type}">${esc(token)}</span>`;
        lastIndex = index + token.length;
    }

    return highlighted + esc(value.slice(lastIndex));
}

async function saveRouteDocs(path, method) {
    const status = $('routeDocsStatus');
    status.textContent = '';
    try {
        const response = await apiFetch('/builder/api/endpoint/docs', {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ path, method, docs: $('routeDocsInput').value })
        });
        const result = await response.json();
        if (!response.ok) throw new Error(result.message || 'Não foi possível salvar a documentação.');
        const docs = $('routeDocsInput').value.trim();
        if (docs) currentOperation['x-builder-docs'] = docs;
        else delete currentOperation['x-builder-docs'];
        $('routeDocsInput').value = docs;
        $('routeDocsPreview').innerHTML = result.html || '<p class="muted">Nenhuma documentação adicional para esta rota.</p>';
        setDocsEditorMode(false);
        status.textContent = 'Documentação salva.';
    } catch (error) {
        status.textContent = error.message;
    }
}

async function saveRequestExample(path, method) {
    const status = $('requestExampleStatus');
    status.textContent = '';
    try {
        const response = await apiFetch('/builder/api/endpoint/example', {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                path,
                method,
                example: $('requestExampleInput').value
            })
        });
        const result = await response.json();
        if (!response.ok) throw new Error(result.message || 'Não foi possível salvar o exemplo.');
        const example = $('requestExampleInput').value.trim();
        if (example) currentOperation['x-builder-example'] = example;
        else delete currentOperation['x-builder-example'];
        $('requestExampleInput').value = example || buildRequestExample(path, method, currentOperation);
        $('requestExampleInput').dispatchEvent(new Event('input', { bubbles: true }));
        status.textContent = 'Exemplo salvo.';
    } catch (error) {
        status.textContent = error.message;
    }
}

function exampleValue(property, name) {
    if (property.example !== undefined) return property.example;
    if (property.default !== undefined) return property.default;
    if (property.type === 'integer' || property.type === 'number') return 0;
    if (property.type === 'boolean') return false;
    if (property.type === 'array') return [];
    if (property.type === 'object') return {};
    return `{{${name}}}`;
}

function escapedRegExp(value) {
    return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function hasPathParameter(pathname, name) {
    const escapedName = escapedRegExp(name);
    return new RegExp(`(?:\\{${escapedName}\\}|%7B${escapedName}%7D)`, 'i').test(pathname)
        || new RegExp(`(^|/)\\:${escapedName}(?=/|$)`, 'i').test(pathname);
}

function replacePathParameter(pathname, name, value) {
    const escapedName = escapedRegExp(name);
    const encodedValue = encodeURIComponent(value);
    const withBraces = pathname.replace(
        new RegExp(`(?:\\{${escapedName}\\}|%7B${escapedName}%7D)`, 'gi'),
        encodedValue
    );
    return withBraces.replace(
        new RegExp(`(^|/)\\:${escapedName}(?=/|$)`, 'gi'),
        (_, prefix) => `${prefix}${encodedValue}`
    );
}

function hasUnresolvedPathParameter(pathname) {
    return /(?:%7B[^/%]+%7D|\{[^/{}]+\}|(?:^|\/):[A-Za-z0-9._-]+(?=\/|$))/i.test(pathname);
}

function requestBodyJson(operation, media, rememberedValue = '', rememberedValues = {}) {
    if (rememberedValue) return rememberedValue;
    if (!operation.requestBody) return '';

    const namedExample = Object.values(media.examples || {}).find((item) => item?.value !== undefined)?.value;
    const explicitExample = media.example !== undefined ? media.example
        : namedExample !== undefined ? namedExample
            : operation.requestBody.example !== undefined ? operation.requestBody.example
                : media.schema?.example !== undefined ? media.schema.example
                    : media.schema?.default;
    const schema = media.schema || {};
    if (explicitExample !== undefined
        && (!explicitExample || typeof explicitExample !== 'object' || Array.isArray(explicitExample))) {
        return JSON.stringify(explicitExample, null, 2);
    }
    if (schema.type === 'array') return JSON.stringify(explicitExample ?? [], null, 2);

    const properties = schema.properties || {};
    let body;
    if (explicitExample !== undefined) body = { ...explicitExample };
    else if (schema.type === 'object' || Object.keys(properties).length) {
        body = Object.fromEntries(
            Object.entries(properties).map(([name, property]) => [name, exampleValue(property, name)])
        );
    } else {
        return schema.type ? JSON.stringify(exampleValue(schema, 'body'), null, 2) : '{}';
    }

    Object.entries(properties).forEach(([name, property]) => {
        const remembered = rememberedValues[`body:${name}`];
        if (remembered === undefined || remembered === '') return;
        body[name] = property.type === 'integer'
            ? Number.parseInt(remembered, 10)
            : property.type === 'number'
                ? Number(remembered)
                : property.type === 'boolean'
                    ? remembered === 'true'
                    : remembered;
    });
    return JSON.stringify(body, null, 2);
}

function buildRequestExample(path, method, operation) {
    const parameters = operation.parameters || [];
    const query = parameters.filter((parameter) => parameter.in === 'query');
    const headers = parameters.filter((parameter) => parameter.in === 'header');
    const queryString = query.map((parameter) => {
        const value = parameter.example ?? parameter.schema?.example ?? parameter.schema?.default ?? `{{${parameter.name}}}`;
        const formatted = String(value);
        const encodedValue = /^\{\{[^{}]+\}\}$/.test(formatted) ? formatted : encodeURIComponent(formatted);
        return `${encodeURIComponent(parameter.name)}=${encodedValue}`;
    }).join('&');
    const lines = [`${String(method).toUpperCase()} {{baseUrl}}${path}${queryString ? `?${queryString}` : ''}`];

    if (headers.length) {
        lines.push('', 'Headers:');
        headers.forEach((parameter) => {
            const value = parameter.example ?? parameter.schema?.example ?? parameter.schema?.default ?? `{{${parameter.name}}}`;
            lines.push(`  ${parameter.name}: ${value}`);
        });
    }

    const media = jsonMedia(operation);
    const body = requestBodyJson(operation, media);
    if (body) {
        lines.push('', 'Content-Type: application/json', '', body);
    }
    return lines.join('\n');
}

async function executeRequest(event, path, method, operation, fields, auth) {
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
    renderCodeView(bodyElement, '');

    try {
        fields.filter((field) => field.required && ['query', 'header'].includes(field.location)).forEach((field) => {
            if (values[field.key] === undefined || values[field.key] === '') {
                throw new Error(`Informe o parâmetro obrigatório: ${field.name}`);
            }
        });
        const baseUrl = new URL(selectedEnvironment);
        const url = new URL($('requestUrl').value.trim(), baseUrl);
        if (url.origin !== baseUrl.origin || url.username || url.password) {
            throw new Error('A URL precisa pertencer ao ambiente selecionado.');
        }
        fields.filter((field) => field.location === 'path').forEach((field) => {
            if (!hasPathParameter(url.pathname, field.name)) return;
            const value = values[field.key];
            if (value === undefined || value === '') {
                throw new Error(`Informe ${field.name} diretamente na URL ou na aba Params.`);
            }
            url.pathname = replacePathParameter(url.pathname, field.name, value);
        });
        if (hasUnresolvedPathParameter(url.pathname)) {
            throw new Error('Substitua os parâmetros de caminho na URL ou informe-os na aba Params.');
        }
        setRouteVariable(path, method, 'url:path', `${url.pathname}${url.search}`, operation);
        fields.filter((field) => field.location === 'query').forEach((field) => {
            const value = values[field.key];
            if (value !== undefined && value !== '') url.searchParams.set(field.name, value);
        });

        const headers = { Accept: 'application/json' };
        fields.filter((field) => field.location === 'header').forEach((field) => {
            if (values[field.key]) headers[field.name] = values[field.key];
        });
        const requestAuth = { ...auth, type: $('runAuthType').value };
        if (requestAuth.type === 'bearer') {
            const token = getToken();
            if (!token) throw new Error('Informe o token Bearer na aba Authorization antes de executar esta rota.');
            headers.Authorization = `Bearer ${token}`;
        } else if (requestAuth.type === 'basic') {
            const username = values['auth:basic:username'] || '';
            const password = values['auth:basic:password'] || '';
            const bytes = new TextEncoder().encode(`${username}:${password}`);
            const binary = [...bytes].map((byte) => String.fromCharCode(byte)).join('');
            headers.Authorization = `Basic ${btoa(binary)}`;
        } else if (requestAuth.type === 'apiKey') {
            const value = values['auth:apiKey:value'];
            if (!value) throw new Error('Informe a API Key para esta rota.');
            if (requestAuth.in === 'query') url.searchParams.set(requestAuth.name, value);
            else headers[requestAuth.name] = value;
        }

        const options = { method: method.toUpperCase(), headers };
        const bodyText = $('runBodyJson').value.trim();
        if (bodyText) {
            try {
                JSON.parse(bodyText);
            } catch {
                throw new Error('O corpo precisa conter um JSON válido.');
            }
            const contentTypes = Object.keys(operation.requestBody?.content || {});
            headers['Content-Type'] = contentTypes.includes('application/json')
                ? 'application/json'
                : contentTypes[0] || 'application/json';
            options.body = bodyText;
        } else if (operation.requestBody?.required) {
            throw new Error('Informe o JSON obrigatório no Body.');
        }

        const response = await fetch(url, { ...options, credentials: 'omit' });
        const raw = await response.text();
        let data = raw;
        try { data = JSON.parse(raw); } catch {}

        if (response.ok && isLoginRoute(path, operation)) {
            const found = findToken(data);
            if (found) setToken(found);
        }

        statusElement.textContent = `${response.status} ${response.statusText}`;
        statusElement.className = `response-status ${response.ok ? 'success' : 'failure'}`;
        renderCodeView(bodyElement, typeof data === 'string' ? data : JSON.stringify(data, null, 2));
    } catch (error) {
        statusElement.textContent = 'Falha na execução';
        statusElement.className = 'response-status failure';
        renderCodeView(bodyElement, `${error.name || 'Erro'}: ${error.message}`);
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
    document.body.classList.remove('route-active');
    let editorAuth = { ...auth };
    const bodyJson = requestBodyJson(operation || {}, jsonMedia(operation || {})) || '{}';
    const exampleToggle = `<button type="button" class="icon-button pane-toggle" data-action="toggle-example" aria-expanded="${!exampleCollapsed}" aria-label="${exampleCollapsed ? 'Mostrar exemplo dos parâmetros' : 'Ocultar exemplo dos parâmetros'}" title="${exampleCollapsed ? 'Mostrar exemplo dos parâmetros' : 'Ocultar exemplo dos parâmetros'}">${panelIcon(exampleCollapsed ? 'left' : 'right')}</button>`;
    const reopenExampleToggle = `<button type="button" class="icon-button pane-toggle example-reopen-toggle" data-action="toggle-example" aria-expanded="${!exampleCollapsed}" aria-label="Mostrar exemplo dos parâmetros" title="Mostrar exemplo dos parâmetros">${panelIcon('left')}</button>`;
    $('workspace').innerHTML = `
        <div class="execution-layout editor-layout${exampleCollapsed ? ' example-collapsed' : ''}">
        <div class="execution-main">
        <form id="editForm" class="workspace-card editor-card">
            <div class="workspace-heading">
                <div><h2 id="editorTitle">${editing ? 'Editar rota' : 'Nova rota'}</h2><p>Configuração da operação OpenAPI</p></div>
                <div class="execution-heading-actions">
                    ${reopenExampleToggle}
                    ${editing ? '<button type="button" class="secondary" id="closeEditor">Cancelar edição</button>' : ''}
                </div>
            </div>
            <div class="editor-grid">
                <div class="execution-field"><label>Método</label><select id="editMethod">${['GET','POST','PUT','PATCH','DELETE','OPTIONS','HEAD'].map((item) => `<option ${item === method ? 'selected' : ''}>${item}</option>`).join('')}</select></div>
                <div class="execution-field"><label>Caminho</label><input id="editPath" value="${esc(path || '')}" required></div>
                <div class="execution-field"><label>Resumo</label><input id="editSummary" value="${esc(operation?.summary || '')}" required></div>
                <div class="execution-field"><label>Grupo / tag</label><input id="editTag" value="${esc(operation?.tags?.[0] || 'Geral')}"></div>
            </div>
            <div class="execution-field"><label>Descrição</label><textarea id="editDescription">${esc(operation?.description || '')}</textarea></div>
            <div class="execution-field request-example-field">
                <label for="editExample">Exemplo da requisição (opcional)</label>
                <div class="json-code-editor request-example-code-editor">
                    <pre class="json-code-highlight" id="editExampleHighlight" aria-hidden="true"><code></code></pre>
                    <textarea id="editExample" class="request-example-editor json-code-input" rows="8" placeholder="Deixe vazio para gerar um exemplo a partir dos parâmetros e do body">${esc(operation?.['x-builder-example'] || '')}</textarea>
                </div>
                <small>Este texto aparece ao lado da rota. Personalize URL, variáveis, headers e body; não inclua senhas ou tokens reais.</small>
            </div>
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
            <h3>Request body</h3>
            <label class="check"><input type="checkbox" id="editBodyEnabled"> Possui corpo JSON</label>
            <label class="check remember-choice"><input type="checkbox" id="editRememberValues"> Lembrar valores da execução neste navegador</label>
            <div id="editBodyFields" hidden>
                <label class="check"><input type="checkbox" id="editBodyRequired"> Corpo obrigatório</label>
                <div class="execution-field body-json-field">
                    <div class="body-json-toolbar">
                        <label for="editBodyJson">JSON padrão da rota</label>
                        <button type="button" class="secondary compact" id="openEditBodyJsonEditor">Abrir editor</button>
                    </div>
                    <div class="json-code-editor">
                        <pre class="json-code-highlight" id="editBodyJsonHighlight" aria-hidden="true"><code></code></pre>
                        <textarea id="editBodyJson" class="body-json-input json-code-input" aria-label="JSON padrão do corpo da rota" spellcheck="false" autocapitalize="off">${esc(bodyJson)}</textarea>
                    </div>
                </div>
            </div>
            <dialog id="editBodyJsonDialog" class="json-editor-dialog" aria-labelledby="editBodyJsonDialogTitle">
                <div class="json-editor-dialog-content">
                    <div class="json-editor-dialog-heading">
                        <h2 id="editBodyJsonDialogTitle">JSON padrão da rota</h2>
                        <button type="button" class="icon-button" data-dialog-close aria-label="Fechar editor" title="Fechar">×</button>
                    </div>
                    <div class="json-code-editor">
                        <pre class="json-code-highlight" id="editBodyJsonDialogHighlight" aria-hidden="true"><code></code></pre>
                        <textarea id="editBodyJsonDialogInput" class="body-json-input json-code-input" aria-label="Editor ampliado do JSON da rota" spellcheck="false" autocapitalize="off"></textarea>
                    </div>
                    <div class="json-editor-dialog-actions">
                        <button type="button" class="secondary" data-dialog-close>Cancelar</button>
                        <button type="button" class="primary" id="applyEditBodyJsonDialog">Aplicar JSON</button>
                    </div>
                </div>
            </dialog>
            <h3>Respostas</h3><div id="editResponses"></div>
            <button type="button" class="secondary" id="addEditResponse">+ Adicionar resposta</button>
            ${editing ? `<div class="editor-actions"><button type="submit" class="primary">Salvar alterações</button><button type="button" class="danger" id="deleteRoute">Excluir rota</button></div>` : '<div class="editor-actions"><button type="submit" class="primary">Criar rota</button></div>'}
            <p id="editStatus" class="muted"></p>
        </form>
        </div>
        <aside class="request-example-panel">
            <div class="request-example-heading">
                ${exampleToggle}
                <h2>Exemplo dos parâmetros</h2>
                <button type="button" class="secondary compact" id="openEditorExampleDialog">Ampliar</button>
            </div>
            <p>Pré-visualização do exemplo personalizado.</p>
            <pre id="requestExamplePreview" class="json-code-view"><code></code></pre>
            <dialog id="editorExampleDialog" class="json-editor-dialog" aria-labelledby="editorExampleDialogTitle">
                <div class="json-editor-dialog-content">
                    <div class="json-editor-dialog-heading">
                        <h2 id="editorExampleDialogTitle">Exemplo dos parâmetros</h2>
                        <button type="button" class="icon-button" data-dialog-close aria-label="Fechar visualização" title="Fechar">×</button>
                    </div>
                    <pre id="editorExampleDialogPreview" class="json-code-view"><code></code></pre>
                    <div class="json-editor-dialog-actions">
                        <button type="button" class="secondary" data-dialog-close>Fechar</button>
                    </div>
                </div>
            </dialog>
        </aside>
        </div>`;
    wireExamplePanelToggles();

    $('editBodyEnabled').checked = Boolean(operation?.requestBody);
    $('editBodyFields').hidden = !operation?.requestBody;
    $('editBodyRequired').checked = Boolean(operation?.requestBody?.required);
    $('editRememberValues').checked = Boolean(operation?.['x-builder-remember-values']);
    $('editAuthType').value = auth.type || 'none';
    renderAuthEditorOptions(auth);
    Object.entries(operation?.responses || {}).forEach(([status, response]) => {
        $('editResponses').insertAdjacentHTML('beforeend', responseEditor(status, response.description));
    });
    if (!$('editResponses').children.length) $('editResponses').insertAdjacentHTML('beforeend', responseEditor('200', 'Requisição realizada com sucesso.'));

    wireJsonIndent($('editBodyJson'));
    wireJsonIndent($('editBodyJsonDialogInput'));
    wireJsonIndent($('editExample'));
    wireJsonHighlight($('editBodyJson'), $('editBodyJsonHighlight'));
    wireJsonHighlight($('editBodyJsonDialogInput'), $('editBodyJsonDialogHighlight'));
    wireJsonHighlight($('editExample'), $('editExampleHighlight'));
    wireJsonEditorDialog(
        $('openEditBodyJsonEditor'),
        $('editBodyJsonDialog'),
        $('editBodyJson'),
        $('editBodyJsonDialogInput'),
        $('applyEditBodyJsonDialog')
    );
    $('editBodyEnabled').addEventListener('change', () => {
        $('editBodyFields').hidden = !$('editBodyEnabled').checked;
        updateEditorExamplePreview();
    });
    $('editExample').addEventListener('input', () => {
        updateEditorExamplePreview();
    });
    $('editBodyJson').addEventListener('input', updateEditorExamplePreview);
    $('editPath').addEventListener('input', updateEditorExamplePreview);
    $('editMethod').addEventListener('change', updateEditorExamplePreview);
    updateEditorExamplePreview();
    wireCodeViewDialog(
        $('openEditorExampleDialog'),
        $('editorExampleDialog'),
        $('requestExamplePreview'),
        $('editorExampleDialogPreview')
    );
    function updateEditorExamplePreview() {
        const manualExample = $('editExample').value;
        if (manualExample.trim()) {
            renderCodeView($('requestExamplePreview'), manualExample);
            return;
        }

        const previewOperation = { ...(operation || {}) };
        if ($('editBodyEnabled').checked) {
            try {
                previewOperation.requestBody = {
                    required: $('editBodyRequired').checked,
                    content: {
                        'application/json': {
                            example: JSON.parse($('editBodyJson').value)
                        }
                    }
                };
            } catch (error) {
                if (!(error instanceof SyntaxError)) throw error;
                renderCodeView(
                    $('requestExamplePreview'),
                    `${$('editMethod').value} ${$('editPath').value}\n\nContent-Type: application/json\n\n${$('editBodyJson').value}`
                );
                return;
            }
        } else {
            delete previewOperation.requestBody;
        }
        renderCodeView(
            $('requestExamplePreview'),
            buildRequestExample($('editPath').value, $('editMethod').value, previewOperation)
        );
    }

    $('editAuthType').addEventListener('change', () => {
        editorAuth = {
            type: $('editAuthType').value,
            name: $('editApiKeyName')?.value || editorAuth.name || 'X-API-Key',
            in: $('editApiKeyIn')?.value || editorAuth.in || 'header'
        };
        renderAuthEditorOptions(editorAuth);
    });
    $('closeEditor')?.addEventListener('click', () => executeRoute(path, method));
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
    const bodyEnabled = $('editBodyEnabled').checked;
    const bodyJson = $('editBodyJson').value;
    if (bodyEnabled) {
        try {
            JSON.parse(bodyJson);
        } catch {
            $('editStatus').textContent = 'O corpo da rota precisa conter um JSON válido.';
            $('editBodyJson').focus();
            return;
        }
    }

    const payload = {
        method: $('editMethod').value.toLowerCase(),
        path: $('editPath').value.trim(),
        summary: $('editSummary').value.trim(),
        description: $('editDescription').value.trim(),
        tag: $('editTag').value.trim() || 'Geral',
        example: $('editExample').value,
        rememberValues: $('editRememberValues').checked,
        auth: authConfigFromEditor(),
        requestBody: {
            enabled: bodyEnabled,
            required: $('editBodyRequired').checked,
            json: bodyJson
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
        const response = await apiFetch('/builder/api/endpoint', {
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
        const response = await apiFetch(`/builder/api/endpoint?path=${encodeURIComponent(editing.oldPath)}&method=${encodeURIComponent(editing.oldMethod)}`, { method: 'DELETE' });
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

function showLogin(message = '') {
    $('loginScreen').hidden = false;
    $('passwordChangeScreen').hidden = true;
    $('appContent').hidden = true;
    $('loginMessage').textContent = message;
}

function showPasswordChange(message = '') {
    $('loginScreen').hidden = true;
    $('passwordChangeScreen').hidden = false;
    $('appContent').hidden = true;
    $('passwordChangeMessage').textContent = message;
    $('newPassword').focus();
}

function renderPermissionGroups(container, groups, selected = []) {
    container.innerHTML = groups.map((group) => `
        <label class="check">
            <input type="checkbox" value="${esc(group)}" ${selected.includes(group) ? 'checked' : ''}>
            ${esc(group)}
        </label>
    `).join('') || '<span class="muted">Não há grupos cadastrados.</span>';
}

function selectedGroups(container, selector = 'input[type="checkbox"]:checked') {
    return [...container.querySelectorAll(selector)].map((input) => input.value);
}

async function renderUserManager() {
    const response = await apiFetch('/builder/api/admin/users');
    const data = await response.json();
    if (!response.ok) throw new Error(data.message || 'Não foi possível carregar as contas.');

    renderPermissionGroups($('newUserGroups'), data.groups);
    $('userList').innerHTML = data.users.map((user) => {
        const isCurrentAdmin = user.isAdmin && user.username === authUser.username;
        const groupsMarkup = user.isAdmin
            ? '<p class="muted">Acesso administrativo completo.</p>'
            : `<div class="permission-groups user-permission-groups">${data.groups.map((group) => `
                <label class="check"><input class="user-group" type="checkbox" value="${esc(group)}"
                    ${user.groups.includes(group) ? 'checked' : ''}> ${esc(group)}</label>
            `).join('')}</div>
            <label class="check"><input class="user-can-edit" type="checkbox" ${user.canEdit ? 'checked' : ''}>
                Pode criar, editar e excluir rotas nos grupos permitidos</label>
            <label class="check"><input class="user-active" type="checkbox" ${user.active ? 'checked' : ''}>
                Conta ativa</label>`;
        return `<article class="user-card" data-username="${esc(user.username)}">
            <div class="user-card-heading">
                <strong>${esc(user.username)}</strong>
                <span>${user.isAdmin ? 'Administrador' : 'Usuário'}</span>
            </div>
            ${groupsMarkup}
            ${(isCurrentAdmin || !user.isAdmin) ? `<input class="user-password-reset" type="password" minlength="12" maxlength="128"
                autocomplete="new-password" placeholder="Nova senha (opcional, mínimo 12 caracteres)">` : ''}
            <div class="user-card-actions">
                <button type="button" class="secondary" data-action="save-user">Salvar alterações</button>
                ${user.isAdmin ? '' : '<button type="button" class="danger" data-action="delete-user">Excluir conta</button>'}
                <span class="muted user-save-status" aria-live="polite"></span>
            </div>
        </article>`;
    }).join('') || '<p class="muted">Nenhuma conta cadastrada.</p>';
}

async function createUser(event) {
    event.preventDefault();
    const status = $('userManagerStatus');
    status.textContent = '';
    try {
        const response = await apiFetch('/builder/api/admin/users', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                username: $('newUsername').value,
                canEdit: $('newUserCanEdit').checked,
                groups: selectedGroups($('newUserGroups'))
            })
        });
        const result = await response.json();
        if (!response.ok) throw new Error(result.message || 'Não foi possível criar a conta.');
        $('userCreateForm').reset();
        status.textContent = 'Conta criada.';
        await renderUserManager();
    } catch (error) {
        status.textContent = error.message;
    }
}

async function manageUserAction(event) {
    const button = event.target.closest('[data-action]');
    if (!button) return;
    const card = button.closest('.user-card');
    const username = card.dataset.username;
    const status = card.querySelector('.user-save-status');
    try {
        if (button.dataset.action === 'delete-user') {
            if (!confirm(`Excluir a conta "${username}"?`)) return;
            const response = await apiFetch(`/builder/api/admin/users/${encodeURIComponent(username)}`, { method: 'DELETE' });
            const result = await response.json();
            if (!response.ok) throw new Error(result.message || 'Não foi possível excluir a conta.');
            await renderUserManager();
            $('userManagerStatus').textContent = 'Conta excluída.';
            return;
        }

        const payload = {};
        const password = card.querySelector('.user-password-reset')?.value || '';
        if (password) payload.password = password;
        if (!card.querySelector('.user-card-heading span').textContent.includes('Administrador')) {
            payload.groups = selectedGroups(card, '.user-group:checked');
            payload.canEdit = card.querySelector('.user-can-edit').checked;
            payload.active = card.querySelector('.user-active').checked;
        }
        const response = await apiFetch(`/builder/api/admin/users/${encodeURIComponent(username)}`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload)
        });
        const result = await response.json();
        if (!response.ok) throw new Error(result.message || 'Não foi possível salvar as permissões.');
        await renderUserManager();
        $('userManagerStatus').textContent = 'Alterações salvas.';
    } catch (error) {
        status.textContent = error.message;
    }
}

async function enterAuthenticatedApp(session) {
    authUser = session.user;
    csrfToken = session.csrfToken;
    if (authUser.mustChangePassword) {
        showPasswordChange();
        return;
    }
    variables = readJson(variableStorageKey(), {});
    $('loginScreen').hidden = true;
    $('passwordChangeScreen').hidden = true;
    $('appContent').hidden = false;
    $('userBadge').classList.add('user-badge');
    const userType = authUser.isAdmin ? 'Administrador' : authUser.canEdit ? 'Editor' : 'Leitor';
    $('userBadge').innerHTML = `<strong>${esc(authUser.username)}</strong><span>${userType}</span>`;
    $('manageUsers').hidden = !authUser.isAdmin;
    $('editEnvironments').hidden = !authUser.isAdmin;
    $('newRoute').hidden = !canEditRoutes();
    const shell = document.querySelector('.builder-shell');
    const applySidebarState = (collapsed) => {
        shell.classList.toggle('sidebar-collapsed', collapsed);
        $('toggleSidebar').setAttribute('aria-expanded', String(!collapsed));
        const label = collapsed ? 'Mostrar coleções' : 'Ocultar coleções';
        $('toggleSidebar').setAttribute('aria-label', label);
        $('toggleSidebar').title = label;
        $('toggleSidebar').innerHTML = panelIcon(collapsed ? 'right' : 'left');
    };
    applySidebarState(localStorage.getItem(STORE.sidebarCollapsed) === 'true');
    $('toggleSidebar').addEventListener('click', () => {
        const collapsed = !shell.classList.contains('sidebar-collapsed');
        localStorage.setItem(STORE.sidebarCollapsed, String(collapsed));
        applySidebarState(collapsed);
    });
    $('settingsMenuToggle').addEventListener('click', () => {
        const opening = $('settingsMenu').hidden;
        setSettingsMenuOpen(opening);
        if (opening) $('settingsMenu').querySelector('[role="menuitem"]:not([hidden])')?.focus();
    });
    document.addEventListener('click', (event) => {
        if (!event.target.closest('.account-menu')) setSettingsMenuOpen(false);
    });
    document.addEventListener('keydown', (event) => {
        const menu = $('settingsMenu');
        if (menu.hidden) return;
        if (event.key === 'Escape') {
            setSettingsMenuOpen(false);
            $('settingsMenuToggle').focus();
            return;
        }
        if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
        const items = [...menu.querySelectorAll('[role="menuitem"]:not([hidden])')];
        const current = items.indexOf(document.activeElement);
        if (current < 0) return;
        event.preventDefault();
        const next = event.key === 'Home'
            ? 0
            : event.key === 'End'
                ? items.length - 1
                : (current + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
        items[next].focus();
    });

    const sessionResponse = await apiFetch('/builder/api/session');
    if (!sessionResponse.ok) throw new Error('Não foi possível iniciar a sessão do Builder.');
    serverSessionId = (await sessionResponse.json()).id;

    const response = await apiFetch('/builder/api/environments');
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

    $('logout').addEventListener('click', async () => {
        setSettingsMenuOpen(false);
        await apiFetch('/builder/api/auth/logout', { method: 'POST' });
        window.location.reload();
    });
    $('manageUsers').addEventListener('click', async () => {
        setSettingsMenuOpen(false);
        closeEnvironmentManager();
        $('userManager').hidden = false;
        $('appContent').classList.add('manager-open');
        document.body.classList.remove('route-active');
        $('userManagerStatus').textContent = '';
        try {
            await renderUserManager();
        } catch (error) {
            $('userManagerStatus').textContent = error.message;
        }
    });
    $('closeUserManager').addEventListener('click', () => {
        $('userManager').hidden = true;
        $('appContent').classList.remove('manager-open');
        if (activeRoute && !editing) document.body.classList.add('route-active');
    });
    $('userCreateForm').addEventListener('submit', createUser);
    $('userList').addEventListener('click', manageUserAction);

    $('routeSearch').addEventListener('input', renderRoutes);
    $('newRoute').addEventListener('click', () => {
        activeRoute = null;
        editing = null;
        currentOperation = null;
        renderRoutes();
        currentAuth = { type: 'none' };
        renderEditor({}, '', '', currentAuth);
    });
    updateTopAuth();
    await refreshEndpoints();
    window.setInterval(checkServerSession, 5000);
}

async function initialize() {
    $('loginForm').addEventListener('submit', async (event) => {
        event.preventDefault();
        const message = $('loginMessage');
        message.textContent = '';
        try {
            const response = await fetch('/builder/api/auth/login', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                credentials: 'same-origin',
                body: JSON.stringify({
                    username: $('loginUsername').value,
                    password: $('loginPassword').value
                })
            });
            const result = await response.json();
            if (!response.ok) throw new Error(result.message || 'Não foi possível entrar.');
            window.location.reload();
        } catch (error) {
            message.textContent = error.message;
        }
    });

    $('passwordChangeForm').addEventListener('submit', async (event) => {
        event.preventDefault();
        const message = $('passwordChangeMessage');
        message.textContent = '';
        const newPassword = $('newPassword').value;
        if (newPassword !== $('confirmNewPassword').value) {
            message.textContent = 'As senhas não conferem.';
            return;
        }
        try {
            const response = await apiFetch('/builder/api/auth/password', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ newPassword })
            });
            const result = await response.json();
            if (!response.ok) throw new Error(result.message || 'Não foi possível alterar a senha.');
            window.location.reload();
        } catch (error) {
            message.textContent = error.message;
        }
    });

    try {
        const response = await fetch('/builder/api/auth/session', { cache: 'no-store', credentials: 'same-origin' });
        if (!response.ok) throw new Error('Não foi possível verificar a sessão de acesso.');
        const session = await response.json();
        if (!session.configured) {
                showLogin('Acesso ainda não configurado. No servidor, execute npm run auth:bootstrap com BUILDER_ADMIN_USERNAME definido.');
            return;
        }
        if (!session.authenticated) {
            showLogin();
            return;
        }
        await enterAuthenticatedApp(session);
    } catch (error) {
        console.error('Não foi possível verificar a sessão de acesso.', error);
        showLogin();
    }
}

async function checkServerSession() {
    try {
        const response = await apiFetch('/builder/api/session', { cache: 'no-store' });
        if (!response.ok) return;
        const session = await response.json();
        if (serverSessionId && session.id !== serverSessionId) {
            sessionTokens = Object.create(null);
            serverSessionId = session.id;
            if ($('tokenInput')) $('tokenInput').value = '';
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
