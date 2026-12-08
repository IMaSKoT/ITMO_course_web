import {invalidate} from "$app/navigation";
import {writable} from "svelte/store";
import {showNotice} from "./stores/notice.js";

export const ACTION_LABELS = {CREATE: "Добавлен", UPDATE: "Изменён", DELETE: "Удалён"};
export const realtimeEvent = writable(null);

let refreshing;

export function refreshSession() {
    if (!refreshing) {
        refreshing = fetch("/session", {method: "POST"}).then(response => {
            if (!response.ok) {
                throw new Error("Сессия истекла, войдите в систему заново");
            }
        }).finally(() => {
            refreshing = null;
        });
    }
    return refreshing;
}

export async function realtimeRequest(path, options) {
    await refreshSession();
    const response = await fetch("/realtime" + path, options);
    const data = await response.json().catch(() => undefined);
    if (!response.ok || data === undefined) {
        const error = new Error(data?.error?.message ?? "Сервис реального времени недоступен");
        error.status = response.status;
        throw error;
    }
    return data;
}

export function connectRealtime(onstatus) {
    let peer;
    let channel;
    let stopped = false;
    let retryTimer;
    let updateTimer;
    let heartbeat;
    let connectionTimer;
    let lastMessage = Date.now();
    let retryDelay = 1000;
    let noticeTimer;
    let pendingEntries = [];

    function close() {
        clearInterval(heartbeat);
        clearTimeout(connectionTimer);
        if (channel) {
            channel.onclose = null;
            channel.onerror = null;
            channel.close();
            channel = null;
        }
        if (peer) {
            peer.onconnectionstatechange = null;
            peer.close();
            peer = null;
        }
    }

    function notify(entry) {
        pendingEntries.push(entry);
        if (noticeTimer) {return;}
        noticeTimer = setTimeout(() => {
            if (pendingEntries.length <= 3) {
                for (const item of pendingEntries) {
                    showNotice(
                        `${ACTION_LABELS[item.action]} студент ${item.fullName} (${item.isuId}). Пользователь: ${item.username}`
                    );
                }
            } else {
                showNotice(
                    `Изменений в списке студентов: ${pendingEntries.length}`
                );
            }
            pendingEntries = [];
            noticeTimer = null;
        }, 2000);
    }

    function refreshPages() {
        clearTimeout(updateTimer);
        updateTimer = setTimeout(async () => {
            try {
                await refreshSession();
                await invalidate("app:students");
                await invalidate("app:journal");
            } catch {
                onstatus("Не удалось обновить данные");
            }
        }, 200);
    }

    function retry() {
        if (stopped || retryTimer) {
            return;
        }
        close();
        onstatus("Связь потеряна, переподключение…");
        retryTimer = setTimeout(connect, retryDelay);
        retryDelay = Math.min(retryDelay * 2, 15000);
    }

    async function connect() {
        retryTimer = null;
        try {
            if (stopped) {
                return;
            }
            const connection = new RTCPeerConnection({iceServers: []});
            peer = connection;
            channel = peer.createDataChannel("notifications", {ordered: true});
            connectionTimer = setTimeout(retry, 20000);
            channel.onopen = () => {
                clearTimeout(connectionTimer);
                retryDelay = 1000;
                lastMessage = Date.now();
                onstatus("");
                realtimeEvent.set({type: "connected"});
                refreshPages();
                heartbeat = setInterval(() => {
                    if (Date.now() - lastMessage > 45000) {
                        retry();
                    } else if (channel?.readyState === "open") {
                        channel.send("ping");
                    }
                }, 15000);
            };
            channel.onmessage = event => {
                lastMessage = Date.now();
                const message = JSON.parse(event.data);
                if (message.type === "journal-entry") {
                    notify(message.entry);
                    refreshPages();
                } else if (message.type === "rag-progress") {
                    realtimeEvent.set(message);
                }
            };
            channel.onclose = retry;
            channel.onerror = retry;
            peer.onconnectionstatechange = () => {
                if (connection.connectionState === "failed") {
                    retry();
                }
            };
            await peer.setLocalDescription(await peer.createOffer());
            await waitForIce(connection);
            if (stopped || peer !== connection) {
                return;
            }
            const answer = await realtimeRequest("/rtc/offer", {
                method: "POST", headers: {"Content-Type": "application/json"},
                body: JSON.stringify(peer.localDescription),
            });
            if (!stopped && peer === connection) {
                await peer.setRemoteDescription(answer);
            }
        } catch {
            retry();
        }
    }

    onstatus("Подключение уведомлений…");
    void connect();
    return () => {
        stopped = true;
        clearTimeout(retryTimer);
        clearTimeout(updateTimer);
        clearTimeout(noticeTimer);
        close();
    };
}

function waitForIce(peer) {
    if (peer.iceGatheringState === "complete") {
        return Promise.resolve();
    }
    return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
            peer.onicegatheringstatechange = null;
            reject(new Error("Не удалось собрать ICE-кандидаты"));
        }, 10000);
        peer.onicegatheringstatechange = () => {
            if (peer.iceGatheringState === "complete") {
                clearTimeout(timer);
                peer.onicegatheringstatechange = null;
                resolve();
            }
        };
    });
}
