import { sendMessageToACA } from './chat-api.js';
import { loadHistory, saveHistory, getFollowPromptState, store_prompt_flag } from './chat-storage.js';
import { marked } from '../vendor/marked/marked.esm.js';
import DOMPurify from '../vendor/dompurify/purify.es.min.js';

const MAX_LEN = 280;
const MIN_LEN = 2;
const MIN_KEY = 'aca_chat_min';
const COUNTER_AT = 220;

const svg = (d, size = 20) =>
    `<svg viewBox="0 0 24 24" width="${size}" height="${size}" aria-hidden="true" focusable="false"><path fill="currentColor" d="${d}"/></svg>`;

const ICONS = {
    chat:  svg('M20 2H4a2 2 0 0 0-2 2v18l4-4h14a2 2 0 0 0 2-2V4a2 2 0 0 0-2-2z', 24),
    close: svg('M19 6.41 17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12z', 24),
    send:  svg('M2.01 21 23 12 2.01 3 2 10l15 2-15 2z', 18),
    down:  svg('M7.41 8.59 12 13.17l4.59-4.58L18 10l-6 6-6-6z', 22),
    bot:   svg('M20 2H4a2 2 0 0 0-2 2v18l4-4h14a2 2 0 0 0 2-2V4a2 2 0 0 0-2-2z', 18),
};

const reducedMotion = () =>
    window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

function el(tag, attrs = {}, ...kids) {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
        if (v !== null && v !== undefined) n.setAttribute(k, v);
    }
    kids.forEach(k => n.append(k));
    return n;
}

const LABEL = 'LCI Chatbot';

// Only http(s) links; anything else (javascript:, data:) is dropped.
function safeUrl(raw) {
    try {
        const u = new URL(String(raw || ''), window.location.href);
        return (u.protocol === 'https:' || u.protocol === 'http:') ? u.href : null;
    } catch {
        return null;
    }
}

// "Related LCI articles" list, built from DOM nodes (textContent) so titles can't inject HTML.
function renderSources(sources) {
    const items = (Array.isArray(sources) ? sources : [])
        .map(src => ({ ...src, href: safeUrl(src && src.link) }))
        .filter(src => src.href);
    if (!items.length) return null;

    const list = el('ul', { class: 'aca-sources-list' });
    for (const src of items) {
        const link = el('a', { href: src.href, target: '_blank', rel: 'noopener' }, String(src.title || src.href));
        const li = el('li', {}, link);
        const author = String(src.author || '').trim();
        if (author && author.toLowerCase() !== 'guest contributor') {
            li.append(el('span', { class: 'aca-sources-author' }, ` · ${author}`));
        }
        list.append(li);
    }
    return el('div', { class: 'aca-sources' },
        el('p', { class: 'aca-sources-title' }, 'Related LCI articles'), list);
}

function renderMessageToHTML(rawText) {
    const html = marked.parse(String(rawText ?? ''), { breaks: true });

    return DOMPurify.sanitize(html, {
        ALLOWED_TAGS: ['b','i','em','strong','a','p','ul','ol','li','code','pre','blockquote','br','span'],
        ALLOWED_ATTR: ['href','title','target','rel','class']
    });
}

export function render(rootID) {
    let chatHistory = loadHistory();
    let pending = false;

    const root = document.getElementById(rootID);
    if (!root) return;
    root.classList.add('aca-no-anim');

    // ---------- Build DOM ----------
    const box = el('div', { class: 'aca-chat' });

    const launcher = el('button', {
        class: 'aca-chat-launcher', type: 'button',
        'aria-controls': 'aca-chat-panel', 'aria-expanded': 'false', 'aria-label': 'Open chat'
    });
    launcher.innerHTML =
        `<span class="aca-launcher-icons" aria-hidden="true">` +
            `<span class="aca-launcher-icon aca-launcher-open">${ICONS.chat}</span>` +
            `<span class="aca-launcher-icon aca-launcher-close">${ICONS.close}</span>` +
        `</span>` +
        `<span class="aca-launcher-label">${LABEL}</span>`;

    const panel = el('div', {
        class: 'aca-chat-panel', id: 'aca-chat-panel',
        role: 'dialog', 'aria-label': LABEL
    });

    const header = el('div', { class: 'aca-chat-header' });
    const avatar = el('span', { class: 'aca-chat-avatar', 'aria-hidden': 'true' });
    avatar.innerHTML = ICONS.bot;
    const titleWrap = el('div', { class: 'aca-chat-title' },
        el('span', { class: 'aca-chat-title-text' }, LABEL),
        el('span', { class: 'aca-chat-badge' }, 'Beta')
    );
    const miniBtn = el('button', {
        class: 'aca-chat-minimize', type: 'button', 'aria-label': 'Minimize chat'
    });
    miniBtn.innerHTML = ICONS.down;
    header.append(avatar, titleWrap, miniBtn);

    const log = el('div', {
        class: 'aca-chat-log', role: 'log', 'aria-live': 'polite', 'aria-relevant': 'additions'
    });

    const welcome = el('div', { class: 'aca-chat-welcome' },
        el('p', { class: 'aca-chat-welcome-title' }, 'Hi there 👋'),
        el('p', {}, 'Ask a question and I’ll do my best to help.')
    );

    const form = el('form', { class: 'aca-chat-form' });
    const input = el('textarea', {
        class: 'aca-chat-input', rows: '1', placeholder: 'Type a message…',
        maxlength: String(MAX_LEN), 'aria-label': 'Message'
    });
    const counter = el('span', { class: 'aca-chat-counter', 'aria-hidden': 'true' });
    const sendBtn = el('button', { class: 'aca-chat-send', type: 'submit', 'aria-label': 'Send message' });
    sendBtn.innerHTML = ICONS.send;
    form.append(input, counter, sendBtn);

    const disclaimer = el('p', { class: 'aca-chat-disclaimer' },
        'AI can make mistakes. Check answers against the linked articles. ');
    const aboutUrl = safeUrl(window.chatConfig && chatConfig.aboutUrl);
    if (aboutUrl) {
        disclaimer.append(el('a', { href: aboutUrl, target: '_blank', rel: 'noopener' }, 'How this works'));
    }

    panel.append(header, log, form, disclaimer);
    box.append(panel, launcher);
    root.append(box);

    // ---------- Scrolling ----------
    function isNearBottom() {
        return log.scrollHeight - log.scrollTop - log.clientHeight < 80;
    }

    function scrollToBottom(smooth = true) {
        log.scrollTo({ top: log.scrollHeight, behavior: smooth && !reducedMotion() ? 'smooth' : 'auto' });
    }

    // ---------- Messages ----------
    function fillBubble(bubble, msg) {
        if (msg.error) {
            bubble.classList.add('is-error');
            bubble.textContent = msg.content;
        } else if (msg.internal) {
            bubble.classList.add('is-card');
            bubble.innerHTML = DOMPurify.sanitize(msg.content, { ADD_ATTR: ['target'] });
        } else if (msg.role === 'assistant') {
            bubble.innerHTML = renderMessageToHTML(msg.content);
            const sources = renderSources(msg.sources);
            if (sources) bubble.append(sources);
        } else {
            bubble.textContent = msg.content;
        }
    }

    function append(msg, { animate = true, forceScroll = false } = {}) {
        if (welcome.isConnected) welcome.remove();
        const stick = forceScroll || isNearBottom();

        const row = el('div', { class: 'aca-chat-row ' + (msg.role === 'user' ? 'user' : 'assistant') });
        if (animate) row.classList.add('is-new');
        const bubble = el('div', { class: 'aca-chat-bubble' });
        fillBubble(bubble, msg);
        row.append(bubble);
        log.append(row);

        if (stick) scrollToBottom(animate);
        return row;
    }

    function addMessage(msg, opts) {
        chatHistory.push(msg);
        saveHistory(chatHistory);
        return append(msg, opts);
    }

    function addTypingBubble() {
        const row = el('div', { class: 'aca-chat-row assistant is-new', 'aria-label': 'Assistant is typing' });
        const bubble = el('div', { class: 'aca-chat-bubble typing' },
            el('span', { class: 'aca-typing-dot' }),
            el('span', { class: 'aca-typing-dot' }),
            el('span', { class: 'aca-typing-dot' })
        );
        row.append(bubble);
        log.append(row);
        scrollToBottom();
        return row;
    }

    function showFollowPrompt() {
        const html_text = `
            <div class="aca-follow-card">
                <div class="aca-follow-title">
                    <span class="dashicons dashicons-megaphone" aria-hidden="true"></span>
                    Contact &amp; Submissions
                </div>
                <p>Enjoying our content? You can reach LCI via social channels on our contact page!</p>
                <div class="aca-follow-actions">
                    <a class="aca-btn" href="/contact" target="_blank" rel="noopener">
                        <span class="dashicons dashicons-admin-links" aria-hidden="true"></span>
                        Contact Page
                    </a>
                    <a class="aca-btn" href="/submissions" target="_blank" rel="noopener">
                        <span class="dashicons dashicons-media-text" aria-hidden="true"></span>
                        Submissions
                    </a>
                    <a class="aca-btn" href="mailto:hello@example.com">
                        <span class="dashicons dashicons-email" aria-hidden="true"></span>
                        Email Us
                    </a>
                </div>
                <small>Note: We don’t accept solicitations from political candidates for interviews or articles.</small>
            </div>
        `;

        addMessage({ role: 'assistant', content: html_text, internal: true });
        store_prompt_flag(true, 7);
    }

    // ---------- Input ----------
    function autoGrow() {
        input.style.height = 'auto';
        input.style.height = Math.min(input.scrollHeight, 120) + 'px';
    }

    function updateComposer() {
        const len = input.value.length;
        sendBtn.disabled = pending || input.value.trim().length < MIN_LEN;
        if (len >= COUNTER_AT) {
            counter.textContent = `${len}/${MAX_LEN}`;
            counter.classList.add('is-visible');
            counter.classList.toggle('is-limit', len >= MAX_LEN);
        } else {
            counter.classList.remove('is-visible', 'is-limit');
        }
    }

    input.addEventListener('input', () => { autoGrow(); updateComposer(); });

    input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
            e.preventDefault();
            if (!sendBtn.disabled) {
                form.requestSubmit ? form.requestSubmit() : sendBtn.click();
            }
        }
    });

    // ---------- Open / close ----------
    function setOpen(open, { focus = true } = {}) {
        box.classList.toggle('is-open', open);
        panel.setAttribute('aria-hidden', String(!open));
        panel.inert = !open;
        launcher.setAttribute('aria-expanded', String(open));
        launcher.setAttribute('aria-label', open ? 'Close chat' : 'Open chat');
        sessionStorage.setItem(MIN_KEY, open ? '0' : '1');

        if (open) {
            scrollToBottom(false);
            if (focus) input.focus({ preventScroll: true });
        } else if (focus && panel.contains(document.activeElement)) {
            launcher.focus({ preventScroll: true });
        }
    }

    launcher.addEventListener('click', () => setOpen(!box.classList.contains('is-open')));
    miniBtn.addEventListener('click', () => setOpen(false));
    panel.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') { e.stopPropagation(); setOpen(false); }
    });

    // ---------- Restore ----------
    if (chatHistory.length) {
        chatHistory.forEach(msg => append(msg, { animate: false, forceScroll: true }));
    } else {
        log.append(welcome);
    }

    // Closed by default. Stays open across page loads only if the visitor opened it this session.
    setOpen(sessionStorage.getItem(MIN_KEY) === '0', { focus: false });
    updateComposer();
    // Let the first paint happen without transitions so the panel doesn't animate on page load.
    requestAnimationFrame(() => requestAnimationFrame(() => root.classList.remove('aca-no-anim')));

    // ---------- Submit ----------
    form.addEventListener('submit', async (e) => {
        e.preventDefault();
        if (pending) return;

        const text = input.value.trim();
        if (text.length < MIN_LEN) return;

        input.value = '';
        autoGrow();
        addMessage({ role: 'user', content: text }, { forceScroll: true });

        pending = true;
        box.classList.add('is-busy');
        updateComposer();

        const typing = addTypingBubble();

        const state = getFollowPromptState();
        const alreadyPrompted = !!(state && state.flag);
        try {
            const reply = await sendMessageToACA(text, chatHistory, alreadyPrompted);
            typing.remove();
            addMessage({ role: 'assistant', content: reply.answer || 'No Answer', sources: reply.sources || [] });

            if (reply.delayPrompt) {
                store_prompt_flag(true, 1);
            } else if (!alreadyPrompted && reply.promptFlag) {
                showFollowPrompt();
            }
        } catch (err) {
            typing.remove();
            // Marked internal so error text is never sent back to the model as conversation history.
            addMessage({ role: 'assistant', content: `Sorry, something went wrong: ${err.message}`, internal: true, error: true });
        } finally {
            pending = false;
            box.classList.remove('is-busy');
            updateComposer();
            if (box.classList.contains('is-open')) input.focus({ preventScroll: true });
        }
    });
}
