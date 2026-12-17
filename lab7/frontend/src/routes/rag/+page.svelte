<script>
    import {onMount} from "svelte";
    import ErrorBox from "#lib/components/ErrorBox.svelte";
    import Loader from "#lib/components/Loader.svelte";
    import {realtimeEvent, realtimeRequest} from "#lib/realtime.js";

    const STAGE_LABELS = {
        queued: "Ожидает запуска",
        preparing: "Подготовка сообщений",
        indexing: "Индексация фрагментов",
        publishing: "Обновление поискового индекса",
        completed: "Индексация завершена",
        failed: "Индексация прервана",
    };

    let {data} = $props();
    let question = $state("");
    let answer = $state(null);
    let questionError = $state(null);
    let asking = $state(false);
    let from = $state("");
    let to = $state("");
    let job = $state(null);
    let jobError = $state(null);
    let starting = $state(false);
    let mounted = false;
    let checking = false;
    const running = $derived(job?.status === "queued" || job?.status === "running");

    function showJob(next) {
        if (next && (!job || next.createdAt > job.createdAt
            || (next.id === job.id && next.revision > job.revision))) {
            job = next;
            if (next.status === "completed" && questionError?.status === 409) {
                questionError = null;
            }
        }
    }

    async function checkJob() {
        if (checking) {
            return;
        }
        checking = true;
        try {
            const result = await realtimeRequest("/rag/jobs/latest");
            if (mounted) {
                showJob(result);
                jobError = null;
            }
        } catch (err) {
            if (mounted) {
                jobError = err.message;
            }
        } finally {
            checking = false;
        }
    }

    async function ask(event) {
        event.preventDefault();
        if (asking || !question.trim()) {
            return;
        }
        asking = true;
        questionError = null;
        answer = null;
        try {
            answer = await realtimeRequest("/rag/questions", {
                method: "POST", headers: {"Content-Type": "application/json"},
                body: JSON.stringify({question}),
            });
        } catch (err) {
            questionError = err;
        } finally {
            asking = false;
        }
    }

    async function startIndex(event) {
        event.preventDefault();
        if (starting || running) {
            return;
        }
        starting = true;
        jobError = null;
        try {
            showJob(await realtimeRequest("/rag/jobs", {
                method: "POST", headers: {"Content-Type": "application/json"},
                body: JSON.stringify({from, to}),
            }));
        } catch (err) {
            jobError = err.message;
            if (err.status === 409) {
                await checkJob();
            }
        } finally {
            starting = false;
        }
    }

    function formatDate(date) {
        const [year, month, day] = date.slice(0, 10).split("-");
        return `${day}.${month}.${year}`;
    }

    onMount(() => {
        if (!data.isAdmin) {
            return;
        }
        mounted = true;
        const unsubscribe = realtimeEvent.subscribe(event => {
            if (event?.type === "rag-progress") {
                showJob(event.job);
            } else if (event?.type === "connected") {
                void checkJob();
            }
        });
        void checkJob();
        return () => {
            mounted = false;
            unsubscribe();
        };
    });
</script>

<h2>Объявления из Telegram</h2>
<section class="transfer-section">
    <h3>Вопрос по чату «ВЯЗЬМА БАРАХОЛКА»</h3>
    <form onsubmit={ask}>
        <div>
            <label for="rag-question">Вопрос об объявлениях</label>
            <textarea id="rag-question" bind:value={question} maxlength="600" rows="3" required disabled={asking}
                aria-describedby="rag-limits"></textarea>
            <small id="rag-limits">До 600 символов и 1024 токенов Qwen3</small>
        </div>
        <button type="submit" disabled={asking || !question.trim()}>Задать вопрос</button>
    </form>
    <ErrorBox error={questionError} />
    <div aria-live="polite">
        {#if asking}<Loader />{/if}
        {#if answer}
            <p class="rag-answer">{answer.answer}</p>
            <small>Токенов Qwen3 в отправленном вопросе — {answer.questionTokens}</small>
            {#if answer.missing.length}
                <h4>Каких сведений не хватает</h4>
                <ul>
                    {#each answer.missing as item (item)}<li>{item}</li>{/each}
                </ul>
            {/if}
            {#if answer.sources.length}
                <h4>Сообщения-источники</h4>
                <ul class="rag-sources">
                    {#each answer.sources as source (`${source.id}:${source.quote}`)}
                        <li>
                            <blockquote>{source.quote}</blockquote>
                            <p>{source.author ?? "Автор недоступен"} · <time datetime={source.date}>{formatDate(source.date)}</time> · ID {source.id}</p>
                        </li>
                    {/each}
                </ul>
            {/if}
        {/if}
    </div>
</section>

{#if data.isAdmin}
    <section class="transfer-section">
        <h3>Индексация сообщений</h3>
        <p class="section-description">Оставьте даты пустыми, чтобы обработать всю выгрузку.</p>
        <form onsubmit={startIndex}>
            <div class="rag-period">
                <div>
                    <label for="rag-from">Начало периода</label>
                    <input id="rag-from" type="date" bind:value={from} max={to || undefined} disabled={starting || running} />
                </div>
                <div>
                    <label for="rag-to">Конец периода</label>
                    <input id="rag-to" type="date" bind:value={to} min={from || undefined} disabled={starting || running} />
                </div>
            </div>
            <button type="submit" disabled={starting || running}>Запустить индексацию</button>
        </form>
        <ErrorBox error={jobError} />
        {#if jobError || running}
            <button type="button" class="secondary" onclick={checkJob}>Проверить состояние</button>
        {/if}
        {#if job}
            <div class="import-result" aria-live="polite">
                <p>{STAGE_LABELS[job.stage]} · Задача {job.id}</p>
                {#if job.total}
                    <p>Обработано {job.processed} из {job.total} фрагментов.</p>
                    <progress max={job.total} value={job.processed} aria-label="Прогресс индексации"></progress>
                {:else if running}
                    <progress aria-label="Подготовка индексации"></progress>
                {/if}
                {#if job.fromDate && job.toDate}
                    <p>Период с {formatDate(job.fromDate)} по {formatDate(job.toDate)}. Сообщений в выгрузке за этот период {job.messageCount}, взято для поиска {job.textCount}.</p>
                {/if}
                <ErrorBox error={job.message} />
            </div>
        {/if}
    </section>
{/if}
