import {hasPrice} from "./evidence.js";
import {activeCollection, readSourcePoints, search} from "./qdrant.js";

const MAX_SOURCES = 8;
const MAX_SOURCE_LENGTH = 1600;
const MAX_CONTEXT_LENGTH = 6500;

function matchedSources(points) {
    const matches = new Map();
    for (const point of points) {
        for (const source of point.payload?.sources ?? []) {
            if (!matches.has(source.id)) {
                matches.set(source.id, source);
            }
            if (matches.size === MAX_SOURCES) {
                return matches;
            }
        }
    }
    return matches;
}

function pricesFirst(parts) {
    const priced = [];
    const other = [];
    for (const part of parts) {
        if (hasPrice(part)) {
            priced.push(part);
        } else {
            other.push(part);
        }
    }
    return priced.concat(other);
}

function collectExcerpts(match, parts, limit) {
    const excerpts = [match];
    let remaining = limit - match.length;
    for (const part of pricesFirst(parts)) {
        if (excerpts.some(excerpt => excerpt.includes(part))) {
            continue;
        }
        const prefix = excerpts.findIndex(excerpt => part.includes(excerpt));
        const extra = part.length - (prefix === -1 ? 0 : excerpts[prefix].length);
        if (extra <= remaining) {
            if (prefix === -1) {
                excerpts.push(part);
            } else {
                excerpts[prefix] = part;
            }
            remaining -= extra;
        }
    }
    return {excerpts, length: limit - remaining};
}

export function assembleSources(matches, points) {
    const parts = new Map();
    for (const point of points) {
        const source = point.payload?.sources?.[0];
        if (source && matches.has(source.id)) {
            const texts = parts.get(source.id) ?? [];
            texts.push(source.text);
            parts.set(source.id, texts);
        }
    }
    let remaining = MAX_CONTEXT_LENGTH;
    const sources = new Map();
    for (const {id, date, author, text} of matches.values()) {
        const limit = Math.min(MAX_SOURCE_LENGTH, remaining);
        if (text.length > limit) {
            continue;
        }
        const {excerpts, length} = collectExcerpts(text, parts.get(id) ?? [], limit);
        sources.set(id, {id, date, author, excerpts});
        remaining -= length;
    }
    return sources;
}

async function findSources(name, vector, question) {
    const points = await search(name, vector, question);
    if (!points) {
        return null;
    }
    const matches = matchedSources(points);
    if (!matches.size) {
        return matches;
    }
    const parts = await readSourcePoints(name, [...matches.keys()]);
    return parts ? assembleSources(matches, parts) : null;
}

export async function loadSources(name, vector, question) {
    const sources = await findSources(name, vector, question);
    if (sources) {
        return sources;
    }
    const current = await activeCollection();
    return current && current !== name ? findSources(current, vector, question) : null;
}
