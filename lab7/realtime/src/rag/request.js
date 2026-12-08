import {HttpError} from "../http.js";

export async function request(url, service, {method = "GET", body, timeout = 10000, allowNotFound = false} = {}) {
    let response;
    try {
        response = await fetch(url, {
            method, redirect: "error", signal: AbortSignal.timeout(timeout),
            headers: body === undefined ? undefined : {"Content-Type": "application/json"},
            body: body === undefined ? undefined : JSON.stringify(body),
        });
    } catch {
        throw new HttpError(503, `${service} недоступен или не ответил вовремя`);
    }
    if (response.status === 404 && allowNotFound) {
        await response.body?.cancel();
        return null;
    }
    if (!response.ok) {
        await response.body?.cancel();
        throw new HttpError(502, `${service} вернул ошибку (HTTP ${response.status})`);
    }
    try {
        return await response.json();
    } catch {
        throw new HttpError(502, `${service} вернул некорректный ответ`);
    }
}
