import {writable} from "svelte/store";

const NOTICE_TIME = 5000;

export const notice = writable([]);

export function showNotice(text, isError = false) {
    const item = {text, isError};

    notice.update(items => [...items, item]);

    setTimeout(() => {
        notice.update(items =>
            items.filter(value => value !== item)
        );
    }, NOTICE_TIME);
}