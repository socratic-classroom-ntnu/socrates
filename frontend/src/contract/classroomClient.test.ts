import { isSessionSwitched, markSessionSwitched, resetSessionSwitched } from './sessionEvents';
import { ACTIVITY_DRAFT_TIMEOUT_MS, ApiError, RECENT_API_ERROR_LIMIT, SESSION_REREAD_TIMEOUT_MS, SessionChangedError, api, command, generateActivityDraft, importYAML, listFeedback, recentApiErrors, recordApiError, sendFeedback, setCSRF, typedApi } from './classroomClient';
afterEach(() => jest.restoreAllMocks());
beforeEach(() => resetSessionSwitched());
test('typed client encodes path and required query values', async () => {
    const fn = jest.fn().mockResolvedValue({ ok: true, status: 200, headers: { get: () => 'application/json' }, json: async () => ({ budget: 3 }) });
    globalThis.fetch = fn;
    await typedApi('/classrooms/{room_id}/budget', 'POST', { path: { room_id: 'room/one' }, query: { live_llm_call_budget: 3 } });
    expect(fn).toHaveBeenCalledWith('/api/v2/classrooms/room%2Fone/budget?live_llm_call_budget=3', expect.objectContaining({ method: 'POST' }));
});
test('Classroom command carries one stable action identity and same-origin credentials', async () => {
    const fn = jest.fn().mockResolvedValue({ ok: true, status: 200, headers: { get: () => 'application/json' }, json: async () => ({ status: 'RECORDED' }) });
    globalThis.fetch = fn;
    setCSRF('csrf-fixture');
    await command('room', 'answer', { option_id: 'a' }, '11111111-1111-4111-8111-111111111111');
    expect(fn).toHaveBeenCalledWith('/api/v2/classrooms/room/commands', expect.objectContaining({ method: 'POST', credentials: 'same-origin' }));
    const init = fn.mock.calls[0][1];
    expect(JSON.parse(init.body).action_id).toBe('11111111-1111-4111-8111-111111111111');
    expect(init.headers['X-CSRF-Token']).toBe('csrf-fixture');
});
test('Classroom API presents domain error without converting it to a successful receipt', async () => {
    globalThis.fetch = jest.fn().mockResolvedValue({ ok: false, status: 409, headers: { get: () => 'application/json' }, json: async () => ({ detail: 'ACTION_ID_PAYLOAD_CONFLICT' }) });
    await expect(api('/classrooms/r', 'POST', {})).rejects.toMatchObject({
        message: '這個操作已經用不同內容送出過，請重新整理後再試。',
        detail: 'ACTION_ID_PAYLOAD_CONFLICT',
        status: 409,
    });
});

test('YAML import sends the source text with the YAML content type', async () => {
    const fn = jest.fn().mockResolvedValue({ ok: true, status: 200, headers: { get: () => 'application/json' }, json: async () => ({ id: 'script-1', revision: 1 }) });
    globalThis.fetch = fn;
    await importYAML('title: 測試\nmode: static\nquestions: []\n');
    const init = fn.mock.calls[0][1];
    expect(init.method).toBe('POST');
    expect(init.headers['Content-Type']).toBe('application/yaml');
    expect(init.body).toContain('title: 測試');
});
test('non-JSON upstream response shows a readable recovery message', async () => {
    globalThis.fetch = jest.fn().mockResolvedValue({ ok: false, status: 530, headers: { get: () => 'text/plain; charset=UTF-8' }, text: async () => 'error code: 1033' });
    await expect(api('/scripts')).rejects.toThrow('服務正在恢復（HTTP 530），請稍後重試。');
});

// 開發控制台的錯誤紀錄：只留最近 20 筆，最新的在前
test('recent API errors keep only the newest entries', () => {
    for (let i = 0; i < RECENT_API_ERROR_LIMIT + 5; i++)
        recordApiError(new ApiError(400 + (i % 100), `CODE_${i}`), { method: 'get', path: `/api/v2/x/${i}` });
    const recent = recentApiErrors();
    expect(recent).toHaveLength(RECENT_API_ERROR_LIMIT);
    expect(recent[0]).toMatchObject({ method: 'GET', path: '/api/v2/x/24', code: 'CODE_24' });
    expect(recent[RECENT_API_ERROR_LIMIT - 1].code).toBe('CODE_5');
});

// DELETE 回 204、沒有 body，是成功，不是「格式錯誤」
test('204 resolves to null', async () => {
    const before = recentApiErrors().length;
    globalThis.fetch = jest.fn().mockResolvedValue({ ok: true, status: 204, headers: { get: () => null }, text: async () => '' });
    await expect(api('/activities/a1', 'DELETE')).resolves.toBeNull();
    expect(recentApiErrors().length).toBe(before);
});
test('an empty 200 body also resolves to null', async () => {
    globalThis.fetch = jest.fn().mockResolvedValue({ ok: true, status: 200, headers: { get: (name: string) => (name.toLowerCase() === 'content-length' ? '0' : '') }, text: async () => '' });
    await expect(api('/activities/a1', 'DELETE')).resolves.toBeNull();
});
test('non-JSON 200 still rejects', async () => {
    globalThis.fetch = jest.fn().mockResolvedValue({ ok: true, status: 200, headers: { get: (name: string) => (name.toLowerCase() === 'content-type' ? 'text/html' : null) }, text: async () => '<html>' });
    await expect(api('/activities/a1')).rejects.toBeInstanceOf(ApiError);
});

// fb011：別的分頁登出又登入，瀏覽器共用的登入 cookie 換了，這個分頁記憶體裡的 CSRF token 對不上
function json(status: number, body: unknown) {
    return { ok: status >= 200 && status < 300, status, headers: { get: (name: string) => (name.toLowerCase() === 'content-type' ? 'application/json' : null) }, json: async () => body };
}
function csrfServer(handlers: Record<string, Array<ReturnType<typeof json>>>) {
    const fn = jest.fn(async (url: string, init: RequestInit) => {
        const key = `${init.method} ${url}`;
        const queue = handlers[key];
        if (!queue?.length) throw new Error('unexpected ' + key);
        return queue.shift();
    });
    globalThis.fetch = fn as unknown as typeof fetch;
    return fn;
}
const csrfRejected = () => json(403, { detail: 'SESSION_CSRF_REQUIRED' });

test('a write rejected for a stale CSRF token reads the sign-in again and resends once with the new token', async () => {
    setCSRF('old-token', 'u-1');
    const fn = csrfServer({
        'POST /api/v2/feedback': [csrfRejected(), json(201, { id: 'f-1' })],
        'GET /api/v2/auth/me': [json(200, { id: 'u-1', csrf_token: 'new-token' })],
    });
    await expect(sendFeedback({ message: '轉圈', page: '/' } as never)).resolves.toEqual({ id: 'f-1' });
    expect(fn).toHaveBeenCalledTimes(3);
    const [first, , resent] = fn.mock.calls.map(call => call[1] as RequestInit & { headers: Record<string, string> });
    expect(first.headers['X-CSRF-Token']).toBe('old-token');
    expect(resent.headers['X-CSRF-Token']).toBe('new-token');
    expect(JSON.parse(resent.body as string)).toEqual({ message: '轉圈', page: '/' });
    // 之後的寫入直接用新 token
    csrfServer({ 'POST /api/v2/feedback': [json(201, { id: 'f-2' })] });
    await sendFeedback({ message: '再一次', page: '/' } as never);
    expect((jest.mocked(globalThis.fetch).mock.calls[0][1] as { headers: Record<string, string> }).headers['X-CSRF-Token']).toBe('new-token');
});

test('when the sign-in now belongs to another account the write is not resent', async () => {
    setCSRF('old-token', 'u-1');
    const fn = csrfServer({
        'POST /api/v2/feedback': [csrfRejected()],
        'GET /api/v2/auth/me': [json(200, { id: 'u-2', csrf_token: 'someone-else' })],
    });
    const failure = await sendFeedback({ message: '舊帳號寫的', page: '/' } as never).catch(error => error);
    expect(failure).toBeInstanceOf(SessionChangedError);
    expect(failure).toBeInstanceOf(ApiError);
    expect(failure).toMatchObject({ reason: 'switched', status: 403, detail: 'SESSION_CSRF_REQUIRED', message: '登入狀態已過期，請重新整理頁面。' });
    expect(fn).toHaveBeenCalledTimes(2);
    // 分頁標成身分已切換：之後的寫入連送都不送
    expect(isSessionSwitched()).toBe(true);
    const next = csrfServer({});
    await expect(sendFeedback({ message: 'x', page: '/' } as never)).rejects.toMatchObject({ name: 'SessionChangedError', reason: 'switched' });
    expect(next).not.toHaveBeenCalled();
});

test('a tab that never knew whose token it held does not resend either', async () => {
    setCSRF('old-token');
    const fn = csrfServer({
        'POST /api/v2/feedback': [csrfRejected()],
        'GET /api/v2/auth/me': [json(200, { id: 'u-1', csrf_token: 'new-token' })],
    });
    await expect(api('/feedback', 'POST', { message: 'x' })).rejects.toMatchObject({ name: 'SessionChangedError', reason: 'switched' });
    expect(fn).toHaveBeenCalledTimes(2);
});

test('a CSRF rejection is retried only once', async () => {
    setCSRF('old-token', 'u-1');
    const fn = csrfServer({
        'POST /api/v2/feedback': [csrfRejected(), csrfRejected()],
        'GET /api/v2/auth/me': [json(200, { id: 'u-1', csrf_token: 'new-token' })],
    });
    const failure = await api('/feedback', 'POST', { message: 'x' }).catch(error => error);
    expect(failure).toBeInstanceOf(ApiError);
    expect(failure).not.toBeInstanceOf(SessionChangedError);
    expect(failure).toMatchObject({ status: 403, detail: 'SESSION_CSRF_REQUIRED' });
    expect(fn).toHaveBeenCalledTimes(3);
});

test('signed out in the meantime, or the sign-in cannot be read, is told apart', async () => {
    setCSRF('old-token', 'u-1');
    csrfServer({
        'POST /api/v2/feedback': [csrfRejected()],
        'GET /api/v2/auth/me': [json(401, { detail: 'LOGIN_REQUIRED' })],
    });
    await expect(api('/feedback', 'POST', { message: 'x' })).rejects.toMatchObject({ name: 'SessionChangedError', reason: 'signed_out' });

    resetSessionSwitched();
    setCSRF('old-token', 'u-1');
    csrfServer({
        'PUT /api/v2/account/locale': [csrfRejected()],
        'GET /api/v2/auth/me': [json(503, { detail: 'down' })],
    });
    await expect(api('/account/locale', 'PUT', { locale: 'en' })).rejects.toMatchObject({ name: 'SessionChangedError', reason: 'refresh_failed' });
    expect(isSessionSwitched()).toBe(false); // 讀不到不代表換了人
});

test('reads are not retried, and other 403s are left as they are', async () => {
    setCSRF('old-token', 'u-1');
    const fn = csrfServer({
        'GET /api/v2/feedback?page=1': [csrfRejected()],
        'POST /api/v2/feedback': [json(403, { detail: 'GUEST_NOT_ALLOWED' })],
    });
    await expect(listFeedback(1)).rejects.toMatchObject({ status: 403, detail: 'SESSION_CSRF_REQUIRED' });
    await expect(api('/feedback', 'POST', { message: 'x' })).rejects.toMatchObject({ status: 403, detail: 'GUEST_NOT_ALLOWED' });
    expect(fn).toHaveBeenCalledTimes(2);
});

test('several writes rejected together share one sign-in read', async () => {
    setCSRF('old-token', 'u-1');
    const fn = csrfServer({
        'POST /api/v2/feedback': [csrfRejected(), csrfRejected(), json(201, { id: 'a' }), json(201, { id: 'b' })],
        'GET /api/v2/auth/me': [json(200, { id: 'u-1', csrf_token: 'new-token' })],
    });
    await Promise.all([api('/feedback', 'POST', { message: 'a' }), api('/feedback', 'POST', { message: 'b' })]);
    expect(fn.mock.calls.filter(call => call[0] === '/api/v2/auth/me')).toHaveLength(1);
});

// fb011 複審：別的分頁換了帳號後，這個分頁不在背景換身分；所有寫入在送出前擋下，讀取照常
test('once the tab is marked as switched, every write is stopped before it is sent and reads still go', async () => {
    setCSRF('old-token', 'u-1');
    markSessionSwitched();
    const fn = csrfServer({ 'GET /api/v2/ai-settings/connection': [json(200, { mode: 'system' })] });
    for (const [path, method] of [['/ai-settings/connection', 'PUT'], ['/account/profile', 'PATCH'], ['/courses', 'POST'], ['/account/avatar', 'DELETE']]) {
        const failure = await api(path, method, {}).catch(error => error);
        expect(failure).toBeInstanceOf(SessionChangedError);
        expect(failure).toMatchObject({ reason: 'switched', status: 403, detail: 'SESSION_CSRF_REQUIRED' });
    }
    await expect(importYAML('title: x')).rejects.toBeInstanceOf(SessionChangedError);
    expect(fn).not.toHaveBeenCalled();
    await expect(api('/ai-settings/connection')).resolves.toEqual({ mode: 'system' });
    expect(fn).toHaveBeenCalledTimes(1);
});

test('a CSRF rejection that finds the tab signed out also marks it as switched', async () => {
    setCSRF('old-token', 'u-1');
    csrfServer({
        'POST /api/v2/feedback': [csrfRejected()],
        'GET /api/v2/auth/me': [json(401, { detail: 'LOGIN_REQUIRED' })],
    });
    await expect(api('/feedback', 'POST', { message: 'x' })).rejects.toMatchObject({ reason: 'signed_out' });
    expect(isSessionSwitched()).toBe(true);
});

test('the same account read back after a CSRF rejection does not mark the tab', async () => {
    setCSRF('old-token', 'u-1');
    csrfServer({
        'POST /api/v2/feedback': [csrfRejected(), json(201, { id: 'f-1' })],
        'GET /api/v2/auth/me': [json(200, { id: 'u-1', csrf_token: 'new-token' })],
    });
    await api('/feedback', 'POST', { message: 'x' });
    expect(isSessionSwitched()).toBe(false);
});

// 複審：共用的 /auth/me 重讀卡住時，寫入不能一直等下去——重讀有硬逾時，每筆寫入也會依自己的 signal 結束等待
function hangingMe(handlers: Record<string, Array<ReturnType<typeof json>>>) {
    const fn = jest.fn((url: string, init: RequestInit) => {
        const key = `${init.method} ${url}`;
        if (key === 'GET /api/v2/auth/me' && !handlers[key]?.length) return new Promise(() => undefined); // 永遠不回應，也不理會 signal
        const queue = handlers[key];
        if (!queue?.length) return Promise.reject(new Error('unexpected ' + key));
        return Promise.resolve(queue.shift());
    });
    globalThis.fetch = fn as unknown as typeof fetch;
    return fn;
}
const settle = async (ms: number) => { await jest.advanceTimersByTimeAsync(ms); };

describe('a sign-in re-read that never answers', () => {
    beforeEach(() => { jest.useFakeTimers(); });
    afterEach(() => { jest.useRealTimers(); });

    test('gives up after the hard timeout without marking the tab, and the next send reads again', async () => {
        setCSRF('old-token', 'u-1');
        const handlers = { 'POST /api/v2/feedback': [csrfRejected(), csrfRejected(), json(201, { id: 'f-2' })] } as Record<string, Array<ReturnType<typeof json>>>;
        const fn = hangingMe(handlers);
        let outcome: unknown = 'pending';
        api('/feedback', 'POST', { message: 'x' }).then(value => { outcome = value; }, error => { outcome = error; });
        await settle(SESSION_REREAD_TIMEOUT_MS - 1);
        expect(outcome).toBe('pending');
        await settle(1);
        expect(outcome).toBeInstanceOf(SessionChangedError);
        expect(outcome).toMatchObject({ reason: 'refresh_failed' });
        expect(isSessionSwitched()).toBe(false);
        // 中止了卡住的那次 /auth/me
        const meCall = fn.mock.calls.find(call => call[0] === '/api/v2/auth/me')!;
        expect((meCall[1] as RequestInit).signal?.aborted).toBe(true);

        // 重送：重新讀一次（不是沿用卡住的那次），讀到同一個人就用新 token 送出
        handlers['GET /api/v2/auth/me'] = [json(200, { id: 'u-1', csrf_token: 'new-token' })];
        await expect(api('/feedback', 'POST', { message: 'x' })).resolves.toEqual({ id: 'f-2' });
        expect(fn.mock.calls.filter(call => call[0] === '/api/v2/auth/me')).toHaveLength(2);
        const last = fn.mock.calls[fn.mock.calls.length - 1][1] as { headers: Record<string, string> };
        expect(last.headers['X-CSRF-Token']).toBe('new-token');
    });

    test("a write stops waiting when its own signal aborts, and others still share the read", async () => {
        setCSRF('old-token', 'u-1');
        let answerMe: (value: unknown) => void = () => undefined;
        const posts = [csrfRejected(), csrfRejected(), json(201, { id: 'b' })];
        const fn = jest.fn((url: string, init: RequestInit) => {
            if (url === '/api/v2/auth/me') return new Promise(resolve => { answerMe = resolve; });
            if (`${init.method} ${url}` === 'POST /api/v2/feedback') return Promise.resolve(posts.shift());
            return Promise.reject(new Error('unexpected ' + url));
        });
        globalThis.fetch = fn as unknown as typeof fetch;
        // 回饋：3 秒沒回應就放棄（正式是 30 秒）
        let feedback: unknown = 'pending';
        sendFeedback({ message: 'a', page: '/' } as never, 3_000).then(value => { feedback = value; }, error => { feedback = error; });
        let other: unknown = 'pending';
        api('/feedback', 'POST', { message: 'b' }).then(value => { other = value; }, error => { other = error; });
        await settle(3_000);
        expect(feedback).toBeInstanceOf(ApiError);
        expect(feedback).not.toBeInstanceOf(SessionChangedError);
        expect(feedback).toMatchObject({ status: 0 });
        expect(other).toBe('pending');
        expect(isSessionSwitched()).toBe(false);
        // 共用的重讀還在：讀回同一個人，另一筆照常重送；放棄的那筆不會重送
        answerMe(json(200, { id: 'u-1', csrf_token: 'new-token' }));
        await settle(0);
        expect(other).toEqual({ id: 'b' });
        expect(fn.mock.calls.filter(call => call[0] === '/api/v2/auth/me')).toHaveLength(1);
        const sentBodies = fn.mock.calls.filter(call => call[0] === '/api/v2/feedback').map(call => JSON.parse((call[1] as RequestInit).body as string).message);
        expect(sentBodies).toEqual(['a', 'b', 'b']);
    });

    test('a write whose signal is already aborted does not wait at all', async () => {
        setCSRF('old-token', 'u-1');
        const controller = new AbortController();
        globalThis.fetch = jest.fn(async (url: string) => {
            if (url === '/api/v2/feedback') { controller.abort(); return csrfRejected(); }
            return new Promise(() => undefined);
        }) as unknown as typeof fetch;
        await expect(typedApi('/feedback', 'POST', { body: { message: 'x', page: '/' } as never, signal: controller.signal })).rejects.toMatchObject({ status: 0 });
    });
});

function hangingServer() {
    const fn = jest.fn((_url: string, init: RequestInit) => new Promise((_resolve, reject) => {
        init.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
    }));
    globalThis.fetch = fn as unknown as typeof fetch;
    return fn;
}
test('AI 出題 gives up a little after the proxy would, as AI_DRAFT_TIMEOUT', async () => {
    jest.useFakeTimers();
    try {
        hangingServer();
        const pending = generateActivityDraft('c-1', { texts: ['一'], urls: [], files: [] });
        const caught = pending.catch(failure => failure);
        await jest.advanceTimersByTimeAsync(ACTIVITY_DRAFT_TIMEOUT_MS - 1);
        let settled = false;
        void caught.then(() => { settled = true });
        await Promise.resolve();
        expect(settled).toBe(false);
        await jest.advanceTimersByTimeAsync(1);
        const failure = await caught;
        expect(failure).toBeInstanceOf(ApiError);
        expect(failure).toMatchObject({ status: 504, detail: 'AI_DRAFT_TIMEOUT' });
    } finally {
        jest.useRealTimers();
    }
});
test('AI 出題 stopped by the page itself is not reported as a timeout', async () => {
    hangingServer();
    const controller = new AbortController();
    const pending = generateActivityDraft('c-1', { texts: ['一'], urls: [], files: [] }, controller.signal).catch(failure => failure);
    controller.abort();
    const failure = await pending;
    expect(failure).not.toMatchObject({ detail: 'AI_DRAFT_TIMEOUT' });
});
test('AI 出題 sends a multipart form: every text, link and file, and lets the browser set the boundary', async () => {
    setCSRF('token', 'u-1');
    const fn = csrfServer({ 'POST /api/v2/courses/c%201/activity-drafts/generate': [json(200, { title: 't', scenario: 's', sources: [] })] });
    const file = new File(['%PDF'], '講義.pdf', { type: 'application/pdf' });
    await expect(generateActivityDraft('c 1', { texts: ['一', '二'], urls: ['https://example.org/a'], files: [file] }))
        .resolves.toEqual({ title: 't', scenario: 's', sources: [] });
    const init = fn.mock.calls[0][1] as RequestInit & { headers: Record<string, string> };
    expect(init.body).toBeInstanceOf(FormData);
    const form = init.body as FormData;
    expect(form.getAll('texts')).toEqual(['一', '二']);
    expect(form.getAll('urls')).toEqual(['https://example.org/a']);
    expect((form.get('files') as File).name).toBe('講義.pdf');
    expect(Object.keys(init.headers).map(key => key.toLowerCase())).not.toContain('content-type');
    expect(init.headers['X-CSRF-Token']).toBe('token');
});
test('AI 出題 without a course goes to the personal bank path with the same form and CSRF token', async () => {
    setCSRF('token', 'u-1');
    const fn = csrfServer({ 'POST /api/v2/teacher-bank/drafts/generate': [json(200, { title: 't', scenario: 's', sources: [] })] });
    await expect(generateActivityDraft(null, { texts: ['一'], urls: [], files: [] }))
        .resolves.toEqual({ title: 't', scenario: 's', sources: [] });
    const init = fn.mock.calls[0][1] as RequestInit & { headers: Record<string, string> };
    expect((init.body as FormData).getAll('texts')).toEqual(['一']);
    expect(init.headers['X-CSRF-Token']).toBe('token');
});

test.each([
    ['signed out', '', '', json(200, { id: 'u-1', csrf_token: 'old-again' })],
    ['switched account', 'token-2', 'u-2', json(401, { detail: 'LOGIN_REQUIRED' })],
])('a sign-in re-read that answers after this tab %s changes nothing', async (_, token, account, answer) => {
    setCSRF('old-token', 'u-1');
    let arrive: () => void = () => undefined;
    const fn = jest.fn((url: string) => url.endsWith('/auth/me')
        ? new Promise(resolve => { arrive = () => resolve(answer); })
        : Promise.resolve(csrfRejected()));
    globalThis.fetch = fn as unknown as typeof fetch;
    const write = sendFeedback({ message: 'x', page: '/' } as never).catch(error => error);
    await new Promise(resolve => setTimeout(resolve, 0));
    setCSRF(token, account);
    arrive();
    expect(await write).toBeInstanceOf(SessionChangedError);
    expect(fn).toHaveBeenCalledTimes(2);
    expect(isSessionSwitched()).toBe(false);
    fn.mockImplementation(() => Promise.resolve(json(201, { id: 'f' })));
    await sendFeedback({ message: 'y', page: '/' } as never);
    expect(((fn.mock.calls[2] as unknown[])[1] as { headers: Record<string, string> }).headers['X-CSRF-Token']).toBe(token || undefined);
});
