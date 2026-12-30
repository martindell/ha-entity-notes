console.log('Entity Notes: Script loading...');

// The public module contains no installation settings. The editor is activated
// only after an authenticated configuration request succeeds.
window.entityNotes = {
    debug: false,
    enableTemplates: false,
    translations: {},
    excludedEntities: [],
    excludedEntityPatterns: [],

    // Convenience methods for users
    enableDebug: function() {
        this.debug = true;
        console.log('Entity Notes: Debug mode enabled. Refresh page or open entity/device dialogs to see debug output.');
    },
    disableDebug: function() {
        this.debug = false;
        console.log('Entity Notes: Debug mode disabled.');
    }
};

// Debug logging function - only logs when debug mode is enabled
function debugLog(message) {
    if (window.entityNotes.debug) {
        console.log(message);
    }
}

// Always log critical messages (errors, warnings, success)
function infoLog(message) {
    console.log(message);
}

function localize(key, replacements) {
    const ha = document.querySelector('home-assistant');
    const lang = ha?.hass?.language || 'en';
    const languageCode = lang.split('-')[0];
    const translations = window.entityNotes.translations || {};
    const strings = translations[lang] || translations[languageCode] || translations['en'] || {};
    let str = strings[key] ?? translations['en']?.[key] ?? key;
    if (replacements) {
        for (const [k, v] of Object.entries(replacements)) {
            str = str.replace(`{${k}}`, () => v);
        }
    }
    return str;
}

function deviceTypeNoteTitle() {
    const title = localize('device_type_notes');
    // Configuration responses may still contain the cached English label.
    return title === 'Device-type notes' ? 'Device-type note' : title;
}

function addEntityNoteLabel() {
    const label = localize('inherited_add_entity');
    return label === 'Add note for this entity' ? 'Add entity note' : label;
}

function emptyNotePlaceholder() {
    const customPlaceholder = window.entityNotes.emptyNotePlaceholder;
    if (typeof customPlaceholder === 'string' && customPlaceholder.trim().length > 0) {
        return customPlaceholder.trim();
    }
    return localize('add_note');
}

function markdownPlaceholder() {
    if (window.entityNotes.hideMarkdownPlaceholder) {
        return emptyNotePlaceholder();
    }
    return localize('markdown_hints');
}

// Match Python's len(str): count Unicode code points, not UTF-16 units.
function noteLength(text) {
    let count = 0;
    for (const character of text) count++;
    return count;
}

class EntityNotesCard extends HTMLElement {
    constructor() {
        super();
        this.attachShadow({ mode: 'open' });
        this.hasExistingNote = false;
        this.isEditing = false;
        this.initialState = null;
        this.redoState = null;
        this.isPreviewVisible = false;
        this.updatedAt = null;
        this.renderedNote = null;
        this.writePending = false;
        this.noteLoaded = false;
        this.loadPending = false;
        this.loadFailed = false;
        debugLog('Entity Notes: EntityNotesCard constructor called');
    }

    async authenticatedFetch(url, options = {}) {
        const ha = document.querySelector('home-assistant');
        const hass = this.hass || (ha && ha.hass);

        options.headers = options.headers || {};
        if (options.body && !options.headers['Content-Type']) {
            options.headers['Content-Type'] = 'application/json';
        }

        // Use HA's built-in fetch method, which automatically renews expired tokens
        if (hass && typeof hass.fetchWithAuth === 'function') {
            return await hass.fetchWithAuth(url, options);
        }

        throw new Error('Authenticated Home Assistant client is unavailable');
    }

    connectedCallback() {
        debugLog('Entity Notes: EntityNotesCard connected');
        // Reparenting the device page card (parking it while empty, restoring
        // it above the info card) re-fires this callback. Re-rendering then
        // would wipe the loaded note, so only render a card that has no
        // content yet.
        if (!this._entityNotesRendered) {
            this.render();
            this.setupEventListeners();
        }
        this.updateNoteHeading();
        if (!this._noteChangedListener) {
            this._noteChangedListener = (event) => {
                const d = event.detail || {};
                const type = this.getAttribute('type') || 'entity';
                const id = this.getAttribute('device-id') || this.getAttribute('entity-id');
                const same = type === 'device_type' ? this.typeKey && d.typeKey === this.typeKey : d.id === id;
                const textarea = this.shadowRoot.querySelector('.entity-notes-textarea');
                if (d.source !== this && d.type === type && same && this.noteLoaded && !this.isEditing
                    && textarea.value === this.initialState) this.loadNote();
            };
            window.addEventListener('entity-notes-changed', this._noteChangedListener);
        }
        this.updateDevicePageVisibility();
    }

    disconnectedCallback() {
        if (this._noteChangedListener) window.removeEventListener('entity-notes-changed', this._noteChangedListener);
        this._noteChangedListener = null;
    }

    render() {
        this._entityNotesRendered = true;
        const maxLength = window.entityNotes.maxNoteLength;
        const previewButtonHtml = window.entityNotes.hidePreviewButton ? '' :
            `<button class="entity-notes-md-button" data-action="toggle-preview" title="${localize('toolbar_toggle_preview')}" style="width: auto; padding: 0 8px;" disabled>${localize('preview')}</button>`;
        const initialPlaceholder = window.entityNotes.hideMarkdownHints ? emptyNotePlaceholder() : markdownPlaceholder();
        this.shadowRoot.innerHTML = `
            <style>
                .entity-notes-container {
                    margin: 8px 0;
                    padding: 8px;
                    border: none;
                    border-radius: 4px;
                    background: transparent;
                    display: flex;
                    flex-direction: column;
                }
                /* On the device page the note renders as a proper card, matching
                   the surrounding HA cards (theme-aware for dark mode). */
                :host([context="device-page"]) .entity-notes-container {
                    margin: 0 0 8px 0;
                    padding: 12px;
                    background: var(--card-background-color, var(--primary-background-color, #fff));
                    border-radius: var(--ha-card-border-radius, 12px);
                    border: 1px solid var(--ha-card-border-color, var(--divider-color, #e0e0e0));
                }
                .entity-notes-formatted {
                    width: 100%;
                    min-height: 36px;
                    padding: 6px 8px;
                    border-radius: 4px;
                    font-family: inherit;
                    font-size: 14px;
                    line-height: 1.4;
                    box-sizing: border-box;
                    word-wrap: break-word;
                }
                .entity-notes-view, .entity-notes-inherited-body {
                    border: 1px solid var(--divider-color, #e0e0e0);
                    background: var(--primary-background-color, #f5f5f5);
                    color: var(--primary-text-color, black);
                }
                .entity-notes-view {
                    cursor: text;
                    order: 1;
                }
                .entity-notes-view:hover {
                    border-color: var(--primary-color, #03a9f4);
                }
                .entity-notes-live-preview {
                    border: 1px dashed var(--primary-color, #03a9f4);
                    background: var(--secondary-background-color, #f5f5f5);
                    color: var(--primary-text-color, black);
                    margin-top: 8px;
                    order: 4;
                }
                .entity-notes-formatted a {
                    color: var(--primary-color, #03a9f4);
                    text-decoration: underline;
                }
                .entity-notes-formatted a:hover {
                    color: var(--accent-color, #0288d1);
                }
                .entity-notes-formatted ul, .entity-notes-formatted ol {
                    margin: 4px 0;
                    padding-left: 20px;
                }
                .entity-notes-formatted li {
                    margin: 2px 0;
                }
                .entity-notes-formatted h1 {
                    font-size: 1.1em;
                    font-weight: bold;
                    margin: 6px 0 2px 0;
                }
                .entity-notes-formatted h2 {
                    font-size: 1em;
                    font-weight: bold;
                    margin: 4px 0 2px 0;
                }
                .entity-notes-formatted hr {
                    border: none;
                    border-top: 1px solid var(--divider-color, #e0e0e0);
                    margin: 6px 0;
                }
                .entity-notes-inherited-body {
                    margin-block: 1em;
                    margin-block: 1lh;
                }
                .entity-notes-inherited-actions {
                    display: flex;
                    flex-wrap: wrap;
                    align-items: stretch;
                    gap: 8px;
                }
                .entity-notes-inherited-actions .entity-notes-button {
                    display: inline-flex;
                    align-items: center;
                    justify-content: center;
                    min-height: 36px;
                    box-sizing: border-box;
                    font-family: inherit;
                    line-height: 1.25;
                    background: var(--secondary-background-color, #eee);
                    color: var(--primary-text-color, #111);
                    border: 1px solid var(--divider-color, #e0e0e0);
                    text-decoration: none;
                }
                .entity-notes-inherited-actions .entity-notes-button:hover {
                    border-color: var(--primary-color, #03a9f4);
                }
                .entity-notes-inherited-actions .entity-notes-button:focus-visible {
                    outline: 2px solid var(--primary-color, #03a9f4);
                    outline-offset: 2px;
                }
                .entity-notes-view.hidden, .entity-notes-live-preview.hidden {
                    display: none;
                }
                .entity-notes-textarea {
                    width: 100%;
                    min-height: 36px;
                    max-height: 300px;
                    padding: 6px 8px;
                    border: 1px solid var(--divider-color, #e0e0e0);
                    border-radius: 4px;
                    background: var(--primary-background-color, white);
                    color: var(--primary-text-color, black);
                    font-family: inherit;
                    font-size: 14px;
                    line-height: 1.4;
                    resize: none;
                    overflow: auto;
                    box-sizing: border-box;
                    outline: none;
                    order: 3;
                }
                .entity-notes-textarea:focus {
                    border-color: var(--primary-color, #03a9f4);
                    box-shadow: 0 0 0 1px var(--primary-color, #03a9f4);
                }
                .entity-notes-textarea.hidden {
                    display: none;
                }
                .entity-notes-actions {
                    display: flex;
                    gap: 8px;
                    margin-top: 8px;
                    justify-content: flex-end;
                    transition: opacity 0.2s ease;
                    order: 6;
                }
                .entity-notes-actions.hidden {
                    display: none;
                }
                .entity-notes-button {
                    padding: 6px 12px;
                    border: none;
                    border-radius: 4px;
                    cursor: pointer;
                    font-size: 12px;
                    font-weight: 500;
                    text-transform: uppercase;
                }
                .entity-notes-save {
                    background: var(--primary-color, #03a9f4);
                    color: white;
                }
                .entity-notes-delete {
                    background: var(--error-color, #f44336);
                    color: white;
                }
                .entity-notes-footer {
                    display: flex;
                    justify-content: space-between;
                    align-items: center;
                    margin-top: 4px;
                    order: 5;
                    flex-wrap: wrap;
                }
                .entity-notes-timestamp {
                    font-size: 11px;
                    color: var(--secondary-text-color, #666);
                }
                .entity-notes-timestamp.hidden {
                    display: none;
                }
                .entity-notes-char-count {
                    font-size: 11px;
                    color: var(--secondary-text-color, #666);
                    margin-left: auto;
                }
                .entity-notes-char-count.warning {
                    color: var(--warning-color, #ff9800);
                }
                .entity-notes-char-count.error {
                    color: var(--error-color, #f44336);
                }
                .entity-notes-edit-controls {
                    display: flex;
                    justify-content: flex-start;
                    align-items: center;
                    margin-bottom: 4px;
                    order: 0;
                    flex-wrap: wrap;
                    gap: 4px;
                }
                .entity-notes-edit-controls.hidden {
                    display: none;
                }
                .entity-notes-persistent-toolbar {
                    display: flex;
                    gap: 4px;
                    align-items: center;
                }
                .entity-notes-toolbar-separator {
                    width: 1px;
                    height: 20px;
                    background-color: var(--divider-color, #e0e0e0);
                    margin: 0 2px;
                }
                .entity-notes-markdown-toolbar {
                    display: flex;
                    justify-content: flex-start;
                    align-items: center;
                    gap: 4px;
                    flex-wrap: wrap;
                }
                .entity-notes-markdown-toolbar.hidden {
                    display: none;
                }
                .entity-notes-md-button {
                    background: var(--secondary-background-color, #f5f5f5);
                    color: var(--primary-text-color, black);
                    border: 1px solid var(--divider-color, #e0e0e0);
                    border-radius: 4px;
                    padding: 2px;
                    cursor: pointer;
                    font-size: 12px;
                    width: 28px;
                    height: 28px;
                    display: flex;
                    align-items: center;
                    justify-content: center;
                    line-height: 1;
                }
                .entity-notes-md-button:hover {
                    background: var(--divider-color, #e0e0e0);
                }
                .entity-notes-md-button:disabled {
                    opacity: 0.5;
                    cursor: not-allowed;
                }
                .entity-notes-md-button b {
                    font-size: 14px;
                }
                .entity-notes-md-button i {
                    font-size: 14px;
                }
            </style>
            <div class="entity-notes-container">
                <div class="entity-notes-heading" style="display:none; align-items:center; justify-content:space-between; gap:8px; margin-bottom:8px;">
                    <strong class="entity-notes-title"></strong>
                    <button class="entity-notes-button entity-notes-edit-note" disabled>${localize('edit_note')}</button>
                </div>
                <div class="entity-notes-shared-info" style="display:none; font-size:12px; color:var(--secondary-text-color); margin-bottom:8px;"></div>
                ${this.isEntityFallbackEnabled() ? `<section class="entity-notes-inherited" hidden aria-label="${localize('inherited_device_note_unnamed')}">
                    <strong class="entity-notes-inherited-title"></strong>
                    <div class="entity-notes-inherited-body entity-notes-formatted"></div>
                    <div class="entity-notes-inherited-actions">
                        <button type="button" class="entity-notes-button entity-notes-add-override">${addEntityNoteLabel()}</button>
                        <a class="entity-notes-button entity-notes-source-device">${localize('inherited_view_device')}</a>
                    </div>
                </section>
                <div class="entity-notes-override-title" hidden><strong>${localize('inherited_entity_title')}</strong></div>
                <div class="entity-notes-override-hint" hidden>${localize('inherited_entity_hint')}</div>` : ''}
                <div class="entity-notes-view entity-notes-formatted hidden"></div>
                <div class="entity-notes-edit-controls hidden">
                    <div class="entity-notes-persistent-toolbar">
                        ${previewButtonHtml}
                    </div>
                    <div class="entity-notes-markdown-toolbar hidden">
                    <button class="entity-notes-md-button" data-action="undo" title="${localize('toolbar_undo')}" disabled>↩</button>
                    <button class="entity-notes-md-button" data-action="redo" title="${localize('toolbar_redo')}" disabled>↪</button>
                    <div class="entity-notes-toolbar-separator"></div>
                    <button class="entity-notes-md-button" data-format="h1" title="${localize('toolbar_heading1')}">H1</button>
                    <button class="entity-notes-md-button" data-format="h2" title="${localize('toolbar_heading2')}">H2</button>
                    <button class="entity-notes-md-button" data-format="bold" title="${localize('toolbar_bold')}"><b>B</b></button>
                    <button class="entity-notes-md-button" data-format="italic" title="${localize('toolbar_italic')}"><i>I</i></button>
                    <button class="entity-notes-md-button" data-format="ul" title="${localize('toolbar_bullet_list')}">&bull;</button>
                    <button class="entity-notes-md-button" data-format="ol" title="${localize('toolbar_numbered_list')}">1.</button>
                    <button class="entity-notes-md-button" data-format="hr" title="${localize('toolbar_divider')}">&mdash;</button>
                    <div class="entity-notes-toolbar-separator"></div>
                    <button class="entity-notes-md-button" data-format="inline-code" title="${localize('toolbar_inline_code')}">\`</button>
                    <button class="entity-notes-md-button" data-format="code-block" title="${localize('toolbar_code_block')}">\`\`\`</button>
                    <button class="entity-notes-md-button" data-format="link" title="${localize('toolbar_insert_link')}">🔗</button>
                    <button class="entity-notes-md-button" data-format="blockquote" title="${localize('toolbar_blockquote')}">”</button>
                    <button class="entity-notes-md-button" data-format="strikethrough" title="${localize('toolbar_strikethrough')}">~</button>
                </div>
                </div>
                <textarea
                    class="entity-notes-textarea hidden"
                    placeholder=""
                    rows="1"
                ></textarea>
                <div class="entity-notes-shared-warning" style="display:none; font-size:12px; color:var(--secondary-text-color); margin-top:8px;">${localize('device_type_edit_warning')}</div>
                <div class="entity-notes-live-preview entity-notes-formatted hidden"></div>
                <div class="entity-notes-footer">
                    <div class="entity-notes-timestamp hidden"></div>
                    <div class="entity-notes-char-count">0/${maxLength}</div>
                </div>
                <div class="entity-notes-actions">
                    <button class="entity-notes-button entity-notes-delete" disabled>${localize('delete')}</button>
                    <button class="entity-notes-button entity-notes-save" disabled>${localize('save')}</button>
                </div>
            </div>
        `;
        this.shadowRoot.querySelector('.entity-notes-textarea').placeholder = initialPlaceholder;
    }

    renderMarkdown(text) {
        const escapeHtml = (str) => str
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;');

        const renderSafeLink = (url, label) => {
            let parsedUrl;
            try {
                parsedUrl = new URL(url.trim(), window.location.origin);
            } catch (error) {
                return escapeHtml(label);
            }

            const allowedProtocols = ['http:', 'https:', 'mailto:'];
            if (!allowedProtocols.includes(parsedUrl.protocol)) {
                return escapeHtml(label);
            }

            const safeUrl = escapeHtml(url);
            return `<a href="${safeUrl}" target="_blank" rel="noopener noreferrer">${escapeHtml(label)}</a>`;
        };

        // Single-pass inline processor: finds the earliest pattern match,
        // escapes the literal text before it, renders the match, then continues.
        const processInline = (raw) => {
            const inlinePatterns = [
                // Each step consumes one character or a parenthesised group.
                // Never repeat a variable-length run of plain URL characters:
                // an unfinished link would backtrack through every partition.
                { re: /\[([^\[\]]+)\]\(((?:[^()\s]|\([^()]*\))+)\)/, render: (m) => renderSafeLink(m[2], m[1]) },
                { re: /\*\*(.+?)\*\*/, render: (m) => `<strong>${escapeHtml(m[1])}</strong>` },
                { re: /\*(.+?)\*/,     render: (m) => `<em>${escapeHtml(m[1])}</em>` },
                { re: /`(.+?)`/,       render: (m) => `<code>${escapeHtml(m[1])}</code>` }, // Inline code
                { re: /~~(.+?)~~/,     render: (m) => `<del>${escapeHtml(m[1])}</del>` },
                { re: /~(.+?)~/,       render: (m) => `<del>${escapeHtml(m[1])}</del>` }, // Strikethrough
                { re: /https?:\/\/[^\s]+/, render: (m) => renderSafeLink(m[0], m[0]) },
            ];

            let result = '';
            let remaining = raw;

            while (remaining.length > 0) {
                let best = null, bestIndex = Infinity, bestPattern = null;
                for (const p of inlinePatterns) {
                    const m = p.re.exec(remaining);
                    if (m && m.index < bestIndex) {
                        best = m; bestIndex = m.index; bestPattern = p;
                    }
                }

                if (!best) {
                    result += escapeHtml(remaining);
                    break;
                }

                result += escapeHtml(remaining.slice(0, bestIndex));
                result += bestPattern.render(best);
                remaining = remaining.slice(bestIndex + best[0].length);
            }

            return result;
        };

        // Process block-level structure line by line
        const lines = text.split('\n');
        const parts = [];
        let listType = null;
        let inCodeBlock = false; // New state for code blocks
        let inBlockquote = false; // New state for blockquotes

        const flushList = () => {
            if (listType) {
                parts.push(`</${listType}>`);
                listType = null;
            }
        };

        for (let i = 0; i < lines.length; i++) {
            const line = lines[i];
            const trimmed = line.trim();

            // Handle fenced code blocks
            if (trimmed.startsWith('```')) {
                flushList();
                if (inCodeBlock) {
                    parts.push('</code></pre>');
                    inCodeBlock = false;
                } else {
                    parts.push('<pre><code>');
                    inCodeBlock = true;
                }
                continue; // Skip further processing for fence lines
            }

            if (inCodeBlock) {
                parts.push(escapeHtml(line) + '\n'); // Render content inside code block as-is, preserving newlines
                continue;
            }

            const h1Match = /^#\s+(.+)$/.exec(trimmed);
            const h2Match = /^##\s+(.+)$/.exec(trimmed);
            const ulMatch = /^[-*]\s+(.+)$/.exec(trimmed);
            const olMatch = /^\d+\.\s+(.+)$/.exec(trimmed);
            const hrMatch = /^-{3,}$/.test(trimmed);

            const blockquoteMatch = /^>\s*(.*)$/.exec(line); // Use 'line' not 'trimmed' to preserve leading spaces for blockquote content

            if (blockquoteMatch) {
                flushList();
                if (!inBlockquote) {
                    parts.push('<blockquote>');
                    inBlockquote = true;
                }
                parts.push(`<p>${processInline(blockquoteMatch[1])}</p>`);
            } else if (h2Match) {
                flushList();
                if (inBlockquote) { parts.push('</blockquote>'); inBlockquote = false; }
                parts.push(`<h2>${processInline(h2Match[1])}</h2>`);
            } else if (h1Match) {
                flushList();
                if (inBlockquote) { parts.push('</blockquote>'); inBlockquote = false; }
                parts.push(`<h1>${processInline(h1Match[1])}</h1>`);
            } else if (hrMatch) {
                flushList();
                if (inBlockquote) { parts.push('</blockquote>'); inBlockquote = false; }
                parts.push('<hr>');
            } else if (ulMatch) {
                if (inBlockquote) { parts.push('</blockquote>'); inBlockquote = false; }
                if (listType !== 'ul') { flushList(); parts.push('<ul>'); listType = 'ul'; } // Flush list if type changes
                parts.push(`<li>${processInline(ulMatch[1])}</li>`);
            } else if (olMatch) {
                if (inBlockquote) { parts.push('</blockquote>'); inBlockquote = false; }
                if (listType !== 'ol') { flushList(); parts.push('<ol>'); listType = 'ol'; } // Flush list if type changes
                parts.push(`<li>${processInline(olMatch[1])}</li>`);
            } else {
                flushList();
                if (inBlockquote) { parts.push('</blockquote>'); inBlockquote = false; }
                if (trimmed === '') {
                    if (i < lines.length - 1) parts.push('<br>');
                } else {
                    const isLast = i === lines.length - 1;
                    parts.push(processInline(trimmed) + (isLast ? '' : '<br>'));
                }
            }
        }

        flushList();
        if (inBlockquote) {
            parts.push('</blockquote>');
            inBlockquote = false;
        }
        return parts.join('');
    }

    updateUndoRedoButtons() {
        const textarea = this.shadowRoot.querySelector('.entity-notes-textarea');
        const undoBtn = this.shadowRoot.querySelector('[data-action="undo"]');
        const redoBtn = this.shadowRoot.querySelector('[data-action="redo"]');
        const previewBtn = this.shadowRoot.querySelector('[data-action="toggle-preview"]');

        if (undoBtn) undoBtn.disabled = textarea.value === this.initialState;
        if (redoBtn) redoBtn.disabled = this.redoState === null;

        if (previewBtn) {
            const isEmpty = textarea.value.trim().length === 0;
            previewBtn.disabled = isEmpty;
            
            if (isEmpty && this.isPreviewVisible) {
                this.togglePreview();
            }
        }
    }

    undo() {
        const textarea = this.shadowRoot.querySelector('.entity-notes-textarea');
        if (textarea.value !== this.initialState) {
            this.redoState = textarea.value; // Save current state for redo
            textarea.value = this.initialState;
            this.updateUndoRedoButtons();
            this.triggerInputEvent(textarea);
            debugLog('Entity Notes: Performed undo.');
        }
    }

    redo() {
        const textarea = this.shadowRoot.querySelector('.entity-notes-textarea');
        if (this.redoState !== null) {
            textarea.value = this.redoState;
            this.redoState = null;
            this.updateUndoRedoButtons();
            this.triggerInputEvent(textarea);
            debugLog('Entity Notes: Performed redo.');
        }
    }

    triggerInputEvent(element) {
        // Trigger input event to update char count, resize, etc.
        element.dispatchEvent(new Event('input', { bubbles: true, cancelable: true }));
    }

    formatTimestamp(unixTimestamp) {
        if (!unixTimestamp) return '';
        const date = new Date(unixTimestamp * 1000);
        if (Number.isNaN(date.getTime())) return '';
        const formatter = new Intl.DateTimeFormat(undefined, {
            year: 'numeric',
            month: '2-digit',
            day: '2-digit',
            hour: '2-digit',
            minute: '2-digit'
        });
        return formatter.format(date);
    }

    updateTimestampDisplay() {
        const tsDiv = this.shadowRoot.querySelector('.entity-notes-timestamp');
        if (window.entityNotes.hideLastModified) {
            tsDiv.classList.add('hidden');
            return;
        }
        if (this.updatedAt) {
            tsDiv.textContent = `🕒 ${this.formatTimestamp(this.updatedAt)}`;
            tsDiv.classList.remove('hidden');
        } else {
            tsDiv.classList.add('hidden');
        }
    }

    formatText(format) {
        const textarea = this.shadowRoot.querySelector('.entity-notes-textarea');
        const start = textarea.selectionStart;
        const end = textarea.selectionEnd;
        const selectedText = textarea.value.substring(start, end);

        let newCursorPos = -1;

        switch (format) {
            case 'h1':
            case 'h2':
            case 'ul':
            case 'ol': {
                const lineStartPos = textarea.value.lastIndexOf('\n', start - 1) + 1;

                // Find end of the line containing the selection end
                let lineEndPos = textarea.value.indexOf('\n', end);
                if (lineEndPos === -1) {
                    lineEndPos = textarea.value.length;
                }
                // If selection ends on a newline, we should not include the next line in the block.
                if (end > 0 && textarea.value[end - 1] === '\n' && end > lineStartPos) {
                    lineEndPos = end - 1;
                }

                const originalBlock = textarea.value.substring(lineStartPos, lineEndPos);
                const lines = originalBlock.split('\n');
                let newBlock;

                const prefix = { h1: '# ', h2: '## ', ul: '- ' }[format];
                const otherPrefixesRegex = /^(# |## |- |\d+\. )/;

                if (format === 'ol') {
                    // Check if all non-empty lines are already numbered
                    const allAreNumbered = lines.filter(l => l.trim() !== '').every(l => /^\d+\.\s/.test(l));
                    if (allAreNumbered) {
                        // If so, remove numbering
                        newBlock = lines.map(l => l.replace(/^\d+\.\s/, '')).join('\n');
                    } else {
                        // Otherwise, add numbering
                        let counter = 1;
                        newBlock = lines.map(l => {
                            if (l.trim() === '') return l; // Keep empty lines
                            return `${counter++}. ${l.replace(otherPrefixesRegex, '')}`;
                        }).join('\n');
                    }
                } else { // h1, h2, ul
                    // Check if all non-empty lines have the prefix
                    const allHavePrefix = lines.filter(l => l.trim() !== '').every(l => l.startsWith(prefix));
                    if (allHavePrefix) {
                        // If so, remove prefix
                        newBlock = lines.map(l => l.startsWith(prefix) ? l.substring(prefix.length) : l).join('\n');
                    } else {
                        // Otherwise, add prefix (and remove any other)
                        newBlock = lines.map(l => {
                            if (l.trim() === '') return l; // Keep empty lines
                            return prefix + l.replace(otherPrefixesRegex, '');
                        }).join('\n');
                    }
                }

                textarea.setRangeText(newBlock, lineStartPos, lineEndPos);
                
                // Adjust selection to cover the new block
                const newEnd = lineStartPos + newBlock.length;
                textarea.setSelectionRange(lineStartPos, newEnd);
                break;
            }
            case 'bold':
            case 'italic': {
                const markers = { bold: '**', italic: '*' };
                const marker = markers[format];
                const replacement = marker + selectedText + marker;
                textarea.setRangeText(replacement, start, end, 'select');

                // Adjust cursor if no text was selected
                if (start === end) {
                    textarea.setSelectionRange(start + marker.length, start + marker.length);
                }
                break;
            }
            case 'hr': {
                const value = textarea.value;
                const textBefore = value.substring(0, start);
                const needsNewlineBefore = start > 0 && textBefore.trim().length > 0 && !textBefore.endsWith('\n\n');
                const prefixNewline = needsNewlineBefore ? (textBefore.endsWith('\n') ? '\n' : '\n\n') : '';

                const textToInsert = prefixNewline + '---\n';
                textarea.setRangeText(textToInsert, start, end);
                newCursorPos = start + textToInsert.length;
                break;
            }
            case 'inline-code': {
                const marker = '`';
                const replacement = marker + selectedText + marker;
                textarea.setRangeText(replacement, start, end, 'select');
                if (start === end) {
                    textarea.setSelectionRange(start + marker.length, start + marker.length);
                }
                break;
            }
            case 'code-block': {
                const marker = '```\n';
                const closingMarker = '\n```';
                let textToInsert;
                let newCursorPos;

                if (selectedText) {
                    textToInsert = marker + selectedText + closingMarker;
                    newCursorPos = start + marker.length; // Cursor at start of selected text in block
                } else {
                    textToInsert = marker + '\n' + closingMarker;
                    newCursorPos = start + marker.length + 1; // Cursor on the empty line inside the block
                }

                textarea.setRangeText(textToInsert, start, end, 'end');
                textarea.setSelectionRange(newCursorPos, newCursorPos);
                break;
            }
            case 'link': {
                const linkText = prompt(localize('prompt_link_text'), selectedText || '');
                if (linkText === null) break; // User cancelled
                const url = prompt(localize('prompt_link_url'), 'https://');
                if (url === null) break; // User cancelled
                
                const linkMarkdown = `[${linkText}](${url})`;
                
                textarea.setRangeText(linkMarkdown, start, end, 'end');
                newCursorPos = start + linkMarkdown.length; // Cursor after the closing parenthesis
                textarea.setSelectionRange(newCursorPos, newCursorPos);
                break;
            }
            case 'blockquote': {
                const lineStartPos = textarea.value.lastIndexOf('\n', start - 1) + 1;
                let lineEndPos = textarea.value.indexOf('\n', end);
                if (lineEndPos === -1) {
                    lineEndPos = textarea.value.length;
                }
                if (end > 0 && textarea.value[end - 1] === '\n' && end > lineStartPos) {
                    lineEndPos = end - 1;
                }

                const originalBlock = textarea.value.substring(lineStartPos, lineEndPos);
                const lines = originalBlock.split('\n');
                const newBlock = lines.map(l => {
                    if (l.startsWith('> ')) {
                        return l.substring(2); // Remove blockquote
                    } else {
                        return '> ' + l; // Add blockquote
                    }
                }).join('\n');

                textarea.setRangeText(newBlock, lineStartPos, lineEndPos);
                const newEnd = lineStartPos + newBlock.length;
                textarea.setSelectionRange(lineStartPos, newEnd);
                break;
            }
            case 'strikethrough': {
                const marker = '~~';
                const replacement = marker + selectedText + marker;
                textarea.setRangeText(replacement, start, end, 'select');
                if (start === end) {
                    textarea.setSelectionRange(start + marker.length, start + marker.length);
                }
                break;
            }
        }

        textarea.focus();
        if (newCursorPos !== -1) {
            textarea.setSelectionRange(newCursorPos, newCursorPos);
        }

        // Trigger input event to update char count etc.
        textarea.dispatchEvent(new Event('input', { bubbles: true, cancelable: true }));
    }

    setupEventListeners() {
        const textarea = this.shadowRoot.querySelector('.entity-notes-textarea');
        const viewDiv = this.shadowRoot.querySelector('.entity-notes-view');
        const charCount = this.shadowRoot.querySelector('.entity-notes-char-count');
        const saveBtn = this.shadowRoot.querySelector('.entity-notes-save');
        const deleteBtn = this.shadowRoot.querySelector('.entity-notes-delete');
            const editControls = this.shadowRoot.querySelector('.entity-notes-edit-controls');
        const markdownToolbar = this.shadowRoot.querySelector('.entity-notes-markdown-toolbar');

            editControls.addEventListener('mousedown', (event) => {
            const button = event.target.closest('.entity-notes-md-button');
            if (button) {
                event.preventDefault(); // Prevent textarea from losing focus
            }
        });

            editControls.addEventListener('click', (event) => {
            const button = event.target.closest('.entity-notes-md-button');
            if (!button) return;

            if (button.dataset.format) {
                this.formatText(button.dataset.format);
            } else if (button.dataset.action === 'undo') {
                this.undo();
            } else if (button.dataset.action === 'redo') {
                this.redo();
                } else if (button.dataset.action === 'toggle-preview') {
                    this.togglePreview();
            }
        });

        textarea.addEventListener('input', () => {
            this.updateCharCount();
            this.autoResize();
            this.updateButtonVisibility();
            this.updateUndoRedoButtons();
                if (this.isPreviewVisible) {
                    this.updateLivePreview();
                }
        });

        textarea.addEventListener('keydown', (event) => {
            if (event.ctrlKey || event.metaKey) { // metaKey for macOS
                if (event.key.toLowerCase() === 'z') {
                    event.preventDefault();
                    this.undo();
                } else if (event.key.toLowerCase() === 'y') {
                    event.preventDefault();
                    this.redo();
                }
            }
        });

        textarea.addEventListener('focus', () => {
            this.updateSharedWarning(true);
            if (window.entityNotes.hideMarkdownHints) {
                textarea.placeholder = markdownPlaceholder();
            }
            this.autoResize();
            this.updateCharCountVisibility();
            this.updateButtonVisibility();
            this.updateEditControlsVisibility();
        });

        textarea.addEventListener('blur', () => {
            if (window.entityNotes.hideMarkdownHints) {
                textarea.placeholder = emptyNotePlaceholder();
            }
            // When textarea loses focus, switch back to view mode if there's content
            // Add a small delay to allow button clicks to register
            setTimeout(() => {
                if (!this.shadowRoot.activeElement) {
                this.switchToViewMode();
                }
                this.updateCharCountVisibility();
                this.updateButtonVisibility();
                this.updateEditControlsVisibility();
            }, 200);
        });

        viewDiv.addEventListener('click', (event) => {
            if (!this.noteLoaded) {
                this.loadNote();
                return;
            }
            // Don't switch to edit mode if clicking on a link or inside a link
            // Check if the clicked element or any parent is a link
            let element = event.target;
            while (element && element !== viewDiv) {
                if (element.tagName === 'A') {
                    event.stopPropagation();
                    return;
                }
                element = element.parentElement;
            }

            this.switchToEditMode();
        });

        // Fokus-Verlust des Textfeldes bei Klick auf "Speichern" und "Löschen" blockieren,
        // da die Buttons sonst je nach Einstellung verschwinden, bevor der Klick ausgeführt wird.
        saveBtn.addEventListener('mousedown', (e) => e.preventDefault());
        deleteBtn.addEventListener('mousedown', (e) => e.preventDefault());

        saveBtn.addEventListener('click', () => this.saveNote());
        deleteBtn.addEventListener('click', () => this.deleteNote());
        this.shadowRoot.querySelector('.entity-notes-add-override')?.addEventListener('click', () => {
            if (!this.noteLoaded || this.writePending || !this.showingInherited) return;
            this.setInheritedDisplay(false, true);
            this.switchToEditMode();
        });
    }

        togglePreview() {
            this.isPreviewVisible = !this.isPreviewVisible;
            const previewDiv = this.shadowRoot.querySelector('.entity-notes-live-preview');
            const previewBtn = this.shadowRoot.querySelector('[data-action="toggle-preview"]');

            if (this.isPreviewVisible) {
                previewDiv.classList.remove('hidden');
                previewBtn.style.background = 'var(--primary-color, #03a9f4)';
                previewBtn.style.color = 'white';
                this.updateLivePreview();
                debugLog('Entity Notes: Live preview enabled');
            } else {
                previewDiv.classList.add('hidden');
                previewBtn.style.background = '';
                previewBtn.style.color = '';
                debugLog('Entity Notes: Live preview disabled');
            }
        }

        updateLivePreview() {
            const textarea = this.shadowRoot.querySelector('.entity-notes-textarea');
            const previewDiv = this.shadowRoot.querySelector('.entity-notes-live-preview');
            const text = textarea.value.trim();

            if (text.length === 0) {
                previewDiv.innerHTML = `<em style="color: var(--secondary-text-color, #666);">${localize('preview_empty')}</em>`;
            return;
        }
        
        // If unchanged from initial state, use the already resolved Jinja2 template
        if (text === (this.initialState ? this.initialState.trim() : '') && this.renderedNote !== null) {
            previewDiv.innerHTML = this.renderMarkdown(this.renderedNote);
            return;
        }

        const maxLength = window.entityNotes.maxNoteLength;
        if (noteLength(text) > maxLength) {
            clearTimeout(this.previewDebounceTimer);
            previewDiv.textContent = localize('note_too_long', { max: maxLength });
            return;
        }

        // Live Jinja2 Rendering: Ask the backend to render if we detect template tags
        if (window.entityNotes.enableTemplates && (text.includes('{{') || text.includes('{%') || text.includes('{#'))) {
            // Immediately show unrendered text so typing doesn't feel sluggish
            previewDiv.innerHTML = this.renderMarkdown(text);
            
            // Clear any existing timeout
            if (this.previewDebounceTimer) {
                clearTimeout(this.previewDebounceTimer);
            }
            
            // Wait 500ms after the user stops typing to ping the backend
            this.previewDebounceTimer = setTimeout(async () => {
                const itemId = this.getAttribute('entity-id') || this.getAttribute('device-id');
                const type = this.getAttribute('type') || 'entity';
                
                try {
                    const response = await this.authenticatedFetch('/api/entity_notes/render', {
                        method: 'POST',
                        body: JSON.stringify({ 
                            note: text,
                            entity_id: type === 'entity' ? itemId : undefined,
                            device_id: type !== 'entity' ? itemId : undefined
                        })
                    });
                    
                    if (response.ok) {
                        const result = await response.json();
                        // Double-check the user hasn't typed more while we were waiting
                        if (textarea.value.trim() === text) {
                            previewDiv.innerHTML = this.renderMarkdown(result.rendered_note ?? text);
                        }
                    }
                } catch (error) {
                    debugLog('Entity Notes: Failed to fetch live render: ' + error);
                }
            }, 500);
        } else {
            // Regular Markdown renders instantly
            previewDiv.innerHTML = this.renderMarkdown(text);
            }
        }

    hasTextareaFocus() {
        const textarea = this.shadowRoot.querySelector('.entity-notes-textarea');
        return document.activeElement === textarea || this.shadowRoot.activeElement === textarea;
    }

    updateEditControlsVisibility() {
        const editControls = this.shadowRoot.querySelector('.entity-notes-edit-controls');
        const markdownToolbar = this.shadowRoot.querySelector('.entity-notes-markdown-toolbar');

        const shouldShowMarkdownToolbar = window.entityNotes.showMarkdownToolbar === true ||
            window.entityNotes.showMarkdownToolbar === 'true';
        const shouldHideUntilFocus = window.entityNotes.hideMarkdownHints === true ||
            window.entityNotes.hideMarkdownHints === 'true';
        const shouldShowEditControls = !shouldHideUntilFocus || this.hasTextareaFocus();

        editControls.classList.toggle('hidden', !shouldShowEditControls);
        markdownToolbar.classList.toggle('hidden', !shouldShowEditControls || !shouldShowMarkdownToolbar);
    }

    updateButtonVisibility() {
        const textarea = this.shadowRoot.querySelector('.entity-notes-textarea');
        const actions = this.shadowRoot.querySelector('.entity-notes-actions');
        const currentText = textarea.value.trim();
        const deleteButton = this.shadowRoot.querySelector('.entity-notes-delete');
        if (deleteButton) deleteButton.hidden = this.hasDeviceFallback && !this.hasExistingNote;
        if (this.showingInherited) {
            actions.classList.add('hidden');
            return;
        }
        if (this.hasDeviceFallback && !this.hasExistingNote) {
            actions.classList.toggle('hidden', !currentText);
            return;
        }
        if (this.hasDeviceFallback) actions.classList.remove('hidden');

        // NEW LOGIC: Check if hide-until-focus mode is enabled
        if (window.entityNotes.hideButtonsUntilFocus) {
            // In hide-until-focus mode, only show buttons when textarea has focus
            const hasFocus = this.hasTextareaFocus();

            if (hasFocus) {
                actions.classList.remove('hidden');
                debugLog('Entity Notes: Showing buttons (textarea has focus)');
            } else {
                actions.classList.add('hidden');
                debugLog('Entity Notes: Hiding buttons (textarea lost focus)');
            }
            return; // Exit early, don't apply other visibility logic
        }

        // EXISTING LOGIC: Original hide-when-empty behavior
        if (!window.entityNotes.hideButtonsWhenEmpty) {
            debugLog('Entity Notes: Always showing buttons (hideButtonsWhenEmpty is false)');
            return;
        }

        // Show buttons if there's text OR if there's an existing note
        const shouldShowButtons = currentText.length > 0 || this.hasExistingNote;

        if (shouldShowButtons) {
            actions.classList.remove('hidden');
            debugLog('Entity Notes: Showing buttons (has text or existing note)');
        } else {
            actions.classList.add('hidden');
            debugLog('Entity Notes: Hiding buttons (no text and no existing note)');
        }
    }

    updateCharCount() {
        const textarea = this.shadowRoot.querySelector('.entity-notes-textarea');
        const charCount = this.shadowRoot.querySelector('.entity-notes-char-count');
        const count = noteLength(textarea.value.trim());
        const maxLength = window.entityNotes.maxNoteLength;

        charCount.textContent = `${count}/${maxLength}`;

        charCount.classList.remove('warning', 'error');
        if (count > maxLength * 0.9) charCount.classList.add('warning');
        if (count > maxLength) charCount.classList.add('error');
        this.updateCharCountVisibility();
    }

    updateCharCountVisibility() {
        const textarea = this.shadowRoot.querySelector('.entity-notes-textarea');
        const charCount = this.shadowRoot.querySelector('.entity-notes-char-count');
        if (!textarea || !charCount) return;

        const hideUntilFocus = window.entityNotes.hideCharCountUntilFocus === true ||
            window.entityNotes.hideCharCountUntilFocus === 'true';
        const isTextareaVisible = !textarea.classList.contains('hidden');
        const shouldShow = isTextareaVisible && (!hideUntilFocus || this.hasTextareaFocus());

        charCount.style.display = shouldShow ? 'block' : 'none';
    }

    autoResize() {
        const textarea = this.shadowRoot.querySelector('.entity-notes-textarea');
        textarea.style.height = 'auto';
        const newHeight = Math.max(40, Math.min(300, textarea.scrollHeight));
        textarea.style.height = newHeight + 'px';
    }

    switchToEditMode() {
        if (!this.noteLoaded || this.showingInherited) return;
        this.isEditing = true;
        this.updateSharedWarning(true);
        const textarea = this.shadowRoot.querySelector('.entity-notes-textarea');
        const viewDiv = this.shadowRoot.querySelector('.entity-notes-view');
        const charCount = this.shadowRoot.querySelector('.entity-notes-char-count');
        this.redoState = null;
        this.updateUndoRedoButtons();

        viewDiv.classList.add('hidden');
        textarea.classList.remove('hidden');
        this.updateCharCountVisibility();
        
        this.updateEditControlsVisibility();

            if (this.isPreviewVisible) {
                this.shadowRoot.querySelector('.entity-notes-live-preview').classList.remove('hidden');
                this.updateLivePreview();
            }

        // Focus the textarea
        setTimeout(() => {
            textarea.focus();
            this.autoResize();
            this.updateEditControlsVisibility();
        }, 10);

        debugLog('Entity Notes: Switched to edit mode');
    }

    switchToViewMode() {
        this.updateSharedWarning(false);
        const textarea = this.shadowRoot.querySelector('.entity-notes-textarea');
        const viewDiv = this.shadowRoot.querySelector('.entity-notes-view');
        const charCount = this.shadowRoot.querySelector('.entity-notes-char-count');
        const markdownToolbar = this.shadowRoot.querySelector('.entity-notes-markdown-toolbar');
        const noteText = textarea.value.trim();

        // Only switch to view mode if there's content and we're not actively editing
        if (noteText.length > 0 && this.isEditing) {
            this.isEditing = false;

            // Convert links to clickable format, use rendered Jinja2 template if unchanged
            const textToRender = (noteText === (this.initialState ? this.initialState.trim() : '') && this.renderedNote !== null) ? this.renderedNote : noteText;
            viewDiv.innerHTML = this.renderMarkdown(textToRender);

            viewDiv.classList.remove('hidden');
            textarea.classList.add('hidden');
            charCount.style.display = 'none';
            markdownToolbar.classList.add('hidden');
                this.shadowRoot.querySelector('.entity-notes-edit-controls').classList.add('hidden');

                // Hide preview when in view mode
                const previewDiv = this.shadowRoot.querySelector('.entity-notes-live-preview');
                if (previewDiv) previewDiv.classList.add('hidden');

            debugLog('Entity Notes: Switched to view mode');
        } else if (noteText.length === 0) {
            // If empty, stay in edit mode (or show placeholder)
            this.isEditing = false;
        }
    }

    updateSharedWarning(editing) {
        const warning = this.shadowRoot.querySelector('.entity-notes-shared-warning');
        warning.style.display = editing && this.noteLoaded && this.getAttribute('type') === 'device_type' ? '' : 'none';
    }

    updateNoteHeading() {
        const type = this.getAttribute('type');
        const heading = this.shadowRoot.querySelector('.entity-notes-heading');
        if (heading && window.entityNotes.enableDeviceTypeNotes && (type === 'device' || type === 'device_type')) {
            heading.style.display = 'flex';
            this.shadowRoot.querySelector('.entity-notes-title').textContent = type === 'device_type'
                ? deviceTypeNoteTitle() : localize('device_notes');
            this.shadowRoot.querySelector('.entity-notes-edit-note').onclick = () => this.switchToEditMode();
        }
    }

    isEntityFallbackEnabled() {
        return (this.getAttribute('type') || 'entity') === 'entity' && !!this.getAttribute('entity-id')
            && window.entityNotes.inheritDeviceNotes === true
            && (window.entityNotes.enableDeviceNotes === true || window.entityNotes.enableDeviceTypeNotes === true);
    }

    setInheritedDisplay(show, drafting = false) {
        this.showingInherited = show;
        const inherited = this.shadowRoot.querySelector('.entity-notes-inherited');
        const title = this.shadowRoot.querySelector('.entity-notes-override-title');
        const hint = this.shadowRoot.querySelector('.entity-notes-override-hint');
        if (inherited) inherited.hidden = !show;
        if (title) title.hidden = show || !(drafting || (this.hasDeviceFallback && this.hasExistingNote));
        if (hint) hint.hidden = !drafting;
    }

    async loadNote() {
        if (this.loadPending || this.writePending) return;
        const itemId = this.getAttribute('entity-id') || this.getAttribute('device-id');
        const type = this.getAttribute('type') || 'entity';
        const apiPath = type === 'device_type' ? 'device_type_notes' : type === 'device' ? 'device_notes' : 'entity_notes';

        debugLog(`Entity Notes: Loading note for ${type} ${itemId}`);
        if (!itemId) return;
        this.loadPending = true;
        this.setInheritedDisplay(false);
        this.hasDeviceFallback = false;
        this.noteLoaded = false;
        this.updateSharedWarning(false);
        this.loadFailed = false;
        this.setWritePending(false);
        const loadingView = this.shadowRoot.querySelector('.entity-notes-view');
        loadingView.textContent = localize('loading_note');
        loadingView.classList.remove('hidden');
        this.shadowRoot.querySelector('.entity-notes-textarea').classList.add('hidden');

        try {
            const fallback = this.isEntityFallbackEnabled();
            const response = await this.authenticatedFetch(`/api/${apiPath}/${encodeURIComponent(itemId)}${fallback ? '?include_device_note=1' : ''}`);
            if (!response.ok) {
                throw new Error(`HTTP ${response.status}`);
            }
            const data = await response.json();
            this.typeKey = data.type_key;
            const sharedInfo = this.shadowRoot.querySelector('.entity-notes-shared-info');
            if (type === 'device_type') {
                sharedInfo.style.display = '';
                sharedInfo.textContent = data.supported === false ? localize('device_type_unavailable') :
                    localize('device_type_shared', {manufacturer: data.manufacturer, model: data.model, count: data.device_count});
                if (data.supported === false) {
                    loadingView.textContent = '';
                    this.hasExistingNote = false;
                    return;
                }
            }

            const textarea = this.shadowRoot.querySelector('.entity-notes-textarea');
            const viewDiv = this.shadowRoot.querySelector('.entity-notes-view');
            const markdownToolbar = this.shadowRoot.querySelector('.entity-notes-markdown-toolbar');
            const noteText = data.note || '';
            const inherited = fallback && !noteText ? data.inherited_device_note : null;
            this.hasDeviceFallback = !!(fallback && (inherited || data.has_device_fallback));
            if (inherited) {
                const shared = inherited.source === 'device_type';
                const title = this.shadowRoot.querySelector('.entity-notes-inherited-title');
                title.textContent = shared ? deviceTypeNoteTitle()
                    : inherited.device_name ? localize('inherited_device_note', {name: inherited.device_name})
                    : localize('inherited_device_note_unnamed');
                this.shadowRoot.querySelector('.entity-notes-source-device').href = `/config/devices/device/${encodeURIComponent(inherited.device_id)}`;
                this.shadowRoot.querySelector('.entity-notes-inherited-body').innerHTML = this.renderMarkdown(inherited.rendered_note ?? '');
            }
            textarea.value = noteText;
            this.renderedNote = data.rendered_note ?? noteText;

            this.updatedAt = data.updated_at || null;
            this.updateTimestampDisplay();

            // Track if there's an existing note
            this.hasExistingNote = noteText.length > 0;
            this.setInheritedDisplay(!!inherited);

            this.noteLoaded = true;
            this.initialState = noteText;
            this.redoState = null;

            this.updateCharCount();
            this.updateButtonVisibility();
            setTimeout(() => this.autoResize(), 10);

            // Show the fallback, the direct note, or the empty editor, never two at once.
            if (inherited) {
                viewDiv.classList.add('hidden');
                textarea.classList.add('hidden');
                markdownToolbar.classList.add('hidden');
                this.shadowRoot.querySelector('.entity-notes-edit-controls').classList.add('hidden');
                this.shadowRoot.querySelector('.entity-notes-char-count').style.display = 'none';
                this.shadowRoot.querySelector('.entity-notes-live-preview')?.classList.add('hidden');
                this.isEditing = false;
            } else if (noteText.length > 0) {
                viewDiv.innerHTML = this.renderMarkdown(this.renderedNote);
                viewDiv.classList.remove('hidden');
                textarea.classList.add('hidden');
                markdownToolbar.classList.add('hidden');
                this.shadowRoot.querySelector('.entity-notes-edit-controls').classList.add('hidden');
                this.shadowRoot.querySelector('.entity-notes-char-count').style.display = 'none';
                this.isEditing = false;
            } else {
                viewDiv.classList.add('hidden');
                textarea.classList.remove('hidden');
                
                this.updateEditControlsVisibility();
                this.updateCharCountVisibility();
                
                this.isEditing = false;
                this.updateUndoRedoButtons();
            }

            debugLog(`Entity Notes: Note loaded for ${type}, hasExistingNote: ${this.hasExistingNote}`);

        } catch (error) {
            console.error(`Entity Notes: Error loading note for ${type}:`, error);
            this.loadFailed = true;
            const viewDiv = this.shadowRoot.querySelector('.entity-notes-view');
            viewDiv.innerHTML = `<em style="color: var(--error-color, #f44336);">${localize('error_loading_note')}</em> <button class="entity-notes-button">${localize('retry_loading_note')}</button>`;
            viewDiv.classList.remove('hidden');
        } finally {
            this.loadPending = false;
            this.setWritePending(false);
            this.updateDevicePageVisibility();
        }
    }

    updateDevicePageVisibility() {
        const container = this.shadowRoot.querySelector('.entity-notes-container');
        // Individual device notes only show once a note exists (or a failed
        // load offers Retry), regardless of the device-type notes setting.
        // Create individual notes in the device settings (pencil) dialog.
        // Keep the shared card visible so a device-type note can be added here.
        const hide = this.getAttribute('context') === 'device-page'
            && this.getAttribute('type') !== 'device_type'
            && !this.hasExistingNote
            && !this.loadFailed;
        // Hiding in place is not enough: as the column's first child the
        // hidden host still trips HA's structural layout rules and pushes the
        // cards below down. Park it at the end of the column while empty, and
        // restore its position above the info card when there is something to
        // show.
        // Moving a connected custom element calls connectedCallback again
        // synchronously. Update visibility before moving so it restores once.
        const wasHidden = this.style?.display === 'none';
        if (this.style) this.style.display = hide ? 'none' : '';
        if (container) container.style.display = hide ? 'none' : '';
        if (hide) {
            const parent = this.parentNode;
            if (parent && parent.lastElementChild !== this) parent.appendChild(this);
        } else if (wasHidden && this._entityNotesPage) {
            const anchor = findDevicePageAnchor(this._entityNotesPage);
            if (anchor?.parent && anchor.before !== this && this.nextSibling !== anchor.before) {
                anchor.parent.insertBefore(this, anchor.before);
            }
        }
    }

    setWritePending(pending) {
        this.writePending = pending;
        for (const selector of ['.entity-notes-save', '.entity-notes-delete', '.entity-notes-edit-note']) {
            const button = this.shadowRoot.querySelector(selector);
            if (button) button.disabled = pending || !this.noteLoaded;
        }
    }

    async saveNote() {
        if (this.writePending || !this.noteLoaded || this.showingInherited) return;
        const itemId = this.getAttribute('entity-id') || this.getAttribute('device-id');
        const type = this.getAttribute('type') || 'entity';
        const apiPath = type === 'device_type' ? 'device_type_notes' : type === 'device' ? 'device_notes' : 'entity_notes';
        const textarea = this.shadowRoot.querySelector('.entity-notes-textarea');
        const originalDraft = textarea.value;
        const note = originalDraft.trim();
        if (this.hasDeviceFallback && !this.hasExistingNote && !note) return;
        const count = noteLength(note);
        const maxLength = window.entityNotes.maxNoteLength;
        if (count > maxLength) {
            alert(localize('note_too_long', { max: maxLength }));
            return;
        }
        this.setWritePending(true);

        debugLog(`Entity Notes: Saving ${type} note (${count} characters)`);

        try {
            const response = await this.authenticatedFetch(`/api/${apiPath}/${encodeURIComponent(itemId)}${this.typeKey ? `?type_key=${encodeURIComponent(this.typeKey)}` : ''}`, {
                method: 'POST',
                body: JSON.stringify({note})
            });

            if (response.ok) {
                const result = await response.json();
                this.updatedAt = result.updated_at ?? null;
                this.renderedNote = result.rendered_note ?? result.note ?? note;
                const savedNote = result.note ?? note;
                const draftUnchanged = textarea.value === originalDraft;
                if (draftUnchanged) textarea.value = savedNote;
                this.initialState = savedNote;
                this.updateTimestampDisplay();

                // Update the existing note status
                this.hasExistingNote = savedNote.length > 0;
                if (this.hasDeviceFallback && savedNote) this.setInheritedDisplay(false);
                if (this.hasDeviceFallback && draftUnchanged && !savedNote) {
                    this.setWritePending(false);
                    await this.loadNote();
                }
                this.updateButtonVisibility();

                // Switch to view mode after saving if there's content
                if (draftUnchanged && savedNote.length > 0) {
                    this.isEditing = true; // Set to true so switchToViewMode will work
                    this.switchToViewMode();
                }

                debugLog(`Entity Notes: Note saved successfully for ${type}, hasExistingNote: ${this.hasExistingNote}`);
                // Let any other card for the same item (e.g. the device page
                // card behind the pencil dialog) refresh itself.
                window.dispatchEvent(new CustomEvent('entity-notes-changed', { detail: { type, id: itemId, typeKey: this.typeKey, source: this } }));
            } else {
                console.error(`Entity Notes: Save failed for ${type} - HTTP ${response.status}`);
                const error = await response.json().catch(() => ({}));
                alert(error.error || localize('save_failed', { status: response.status }));
            }
        } catch (error) {
            console.error(`Entity Notes: Error saving note for ${type}:`, error);
            alert(localize('save_connection_error'));
        } finally {
            this.setWritePending(false);
            this.updateDevicePageVisibility();
        }
    }

    async deleteNote() {
        if (this.writePending || !this.noteLoaded || this.showingInherited || (this.hasDeviceFallback && !this.hasExistingNote)) return;
        const itemId = this.getAttribute('entity-id') || this.getAttribute('device-id');
        const type = this.getAttribute('type') || 'entity';
        const apiPath = type === 'device_type' ? 'device_type_notes' : type === 'device' ? 'device_notes' : 'entity_notes';

        // New confirmation logic
        if (window.entityNotes.confirmDelete === true || window.entityNotes.confirmDelete === 'true') {
            if (!confirm(type === 'device_type' ? localize('confirm_delete_device_type') : this.hasDeviceFallback ? localize('inherited_delete_override') : localize('confirm_delete', { type, item_id: itemId }))) {
                debugLog(`Entity Notes: Delete cancelled for ${type} ${itemId}`); // User cancelled deletion
                return;
            }
        }

        const textarea = this.shadowRoot.querySelector('.entity-notes-textarea');
        const originalDraft = textarea.value;
        this.setWritePending(true);
        debugLog(`Entity Notes: Deleting note for ${type} ${itemId}`);

        try {
            const response = await this.authenticatedFetch(`/api/${apiPath}/${encodeURIComponent(itemId)}${this.typeKey ? `?type_key=${encodeURIComponent(this.typeKey)}` : ''}`, {
                method: 'DELETE'
            });

            // Only the notes API's explicit "already absent" response is success.
            // A generic 404 (for example, a missing route) remains an error.
            let alreadyAbsent = false;
            if (response.status === 404) {
                const result = await response.json().catch(() => null);
                alreadyAbsent = result?.status === 'not_found';
            }
            if (response.ok || alreadyAbsent) {
                const textarea = this.shadowRoot.querySelector('.entity-notes-textarea');
                const viewDiv = this.shadowRoot.querySelector('.entity-notes-view');

                // A slow delete must not erase text entered while it was pending.
                const reloadFallback = this.hasDeviceFallback && textarea.value === originalDraft;
                if (textarea.value === originalDraft) textarea.value = '';
                this.initialState = '';
                this.renderedNote = '';
                this.redoState = null;
                viewDiv.innerHTML = '';
                
                this.updatedAt = null;
                this.updateTimestampDisplay();
                
                // Ensure we return to empty edit mode cleanly
                viewDiv.classList.add('hidden');
                textarea.classList.remove('hidden');
                this.updateCharCountVisibility();
                this.isEditing = true;
                this.updateSharedWarning(true);
                
                this.updateEditControlsVisibility();
                
                this.hasExistingNote = false;

                this.updateCharCount();
                this.updateButtonVisibility();
                this.updateUndoRedoButtons();
                this.autoResize();
                debugLog(`Entity Notes: Note deleted successfully for ${type}`);
                if (reloadFallback) {
                    this.setWritePending(false);
                    await this.loadNote();
                }
                // Let any other card for the same item refresh itself.
                window.dispatchEvent(new CustomEvent('entity-notes-changed', { detail: { type, id: itemId, typeKey: this.typeKey, source: this } }));
            } else {
                console.error(`Entity Notes: Delete failed for ${type} - HTTP ${response.status}`);
                alert(localize('delete_failed', { status: response.status }));
            }
        } catch (error) {
            console.error(`Entity Notes: Error deleting note for ${type}:`, error);
            alert(localize('delete_connection_error'));
        } finally {
            this.setWritePending(false);
            this.updateDevicePageVisibility();
        }
    }
}

// Register the custom element
if (!customElements.get('entity-notes-card')) {
    customElements.define('entity-notes-card', EntityNotesCard);
    infoLog('Entity Notes: Integration loaded successfully');
}

// Store reference for debugging
window.entityNotes.EntityNotesCard = EntityNotesCard;

function findEntityId(dialog) {
    debugLog('Entity Notes: Finding entity ID for dialog');

    // Try multiple methods to get entity ID
    const methods = [
        () => dialog.stateObj?.entity_id,
        () => dialog._stateObj?.entity_id,
        () => dialog.entityId,
        () => dialog._entityId,
        () => dialog.getAttribute?.('entity-id'),
        () => dialog.dataset?.entityId,
        () => {
            const stateObj = dialog.querySelector?.('[state-obj]')?.stateObj;
            return stateObj?.entity_id;
        }
    ];

    for (const method of methods) {
        try {
            const entityId = method();
            if (entityId) {
                debugLog('Entity Notes: Found entity ID: ' + entityId);
                return entityId;
            }
        } catch (e) {
            // Continue to next method
        }
    }

    debugLog('Entity Notes: No entity ID found');
    return null;
}

function findDialogContentArea(dialog) {
    if (!dialog?.shadowRoot) return null;

    // These selectors identify the actual scrollable content body of a dialog.
    // Ordered from most-specific (new HA/WebAwesome) to legacy (MDC).
    // [slot="content"] is intentionally excluded — it matches wrapper elements
    // (e.g. ha-dialog itself), not the inner content area.
    const contentSelectors = [
        '.dialog__body',      // WebAwesome wa-dialog (HA 2026.4+)
        '[part="body"]',      // WebAwesome CSS parts
        '.body',              // ha-dialog body class
        '.body.ha-scrollbar',
        '.content-wrapper',
        '.content',           // Legacy HA
        '.mdc-dialog__content', // Legacy MDC
        '.dialog-content',
        'ha-dialog-content',
    ];

    // Recursively walk shadow roots up to maxDepth levels deep.
    // Does NOT descend into children of a matching element.
    function searchShadow(shadowRoot, depth) {
        if (!shadowRoot || depth <= 0) return null;

        for (const sel of contentSelectors) {
            try {
                const el = shadowRoot.querySelector(sel);
                if (el) {
                    debugLog('Entity Notes: Found content area (depth ' + (6 - depth) + ') with selector: ' + sel);
                    return el;
                }
            } catch (e) {}
        }

        // Recurse into shadow roots of direct and nested children
        const children = shadowRoot.querySelectorAll('*');
        for (const child of children) {
            if (child.shadowRoot) {
                const result = searchShadow(child.shadowRoot, depth - 1);
                if (result) return result;
            }
        }
        return null;
    }

    return searchShadow(dialog.shadowRoot, 6);
}

// Match an entire entity ID against simple glob patterns without evaluating a
// regular expression supplied through settings. * matches any run, ? one char.
function entityIdMatchesGlob(entityId, pattern) {
    let idIndex = 0, patternIndex = 0, starIndex = -1, retryIndex = 0;
    while (idIndex < entityId.length) {
        if (patternIndex < pattern.length &&
            (pattern[patternIndex] === '?' || pattern[patternIndex] === entityId[idIndex])) {
            idIndex++;
            patternIndex++;
        } else if (pattern[patternIndex] === '*') {
            starIndex = patternIndex++;
            retryIndex = idIndex;
        } else if (starIndex !== -1) {
            patternIndex = starIndex + 1;
            idIndex = ++retryIndex;
        } else {
            return false;
        }
    }
    while (pattern[patternIndex] === '*') patternIndex++;
    return patternIndex === pattern.length;
}

function isEntityExcluded(entityId) {
    return window.entityNotes.excludedEntities?.includes(entityId) ||
        window.entityNotes.excludedEntityPatterns?.some(pattern => entityIdMatchesGlob(entityId, pattern));
}

function injectNotesIntoDialog(dialog) {
    debugLog('Entity Notes: Attempting to inject notes into dialog');

    if (!dialog || !dialog.shadowRoot) {
        debugLog('Entity Notes: No dialog or shadowRoot found');
        return;
    }

    // Check if already injected (use a property flag since card may be in nested shadow root)
    const entityId = findEntityId(dialog);
    if (!entityId) {
        debugLog('Entity Notes: No entity ID found for dialog');
        return;
    }

    // Check if already injected for this specific entity
    if (dialog._entityNotesInjectedFor === entityId) {
        debugLog('Entity Notes: Notes already injected for entity: ' + entityId);
        return;
    }

    const contentArea = findDialogContentArea(dialog);

    if (!contentArea) {
        debugLog('Entity Notes: No content area found');
        return;
    }

    // Remove any stale card from a previous entity (dialog element is reused)
    const existing = contentArea.querySelector('entity-notes-card');
    if (existing) existing.remove();

    // The dialog can be reused for another entity; clear its previous card even
    // when the newly selected entity is excluded. Notes remain stored unchanged.
    if (isEntityExcluded(entityId)) {
        dialog._entityNotesInjectedFor = entityId;
        return;
    }

    // Create and inject notes card
    const notesCard = document.createElement('entity-notes-card');
    notesCard.setAttribute('entity-id', entityId);
    contentArea.appendChild(notesCard);
    dialog._entityNotesInjectedFor = entityId;

    debugLog('Entity Notes: Notes card injected for entity: ' + entityId);

    // Load the note after a short delay
    setTimeout(() => {
        notesCard.loadNote();
    }, 100);
}

function findDeviceId(dialog) {
    debugLog('Entity Notes: Finding device ID for dialog');

    // Try multiple methods to get device ID
    const methods = [
        () => dialog._params?.device?.id,
        () => dialog._params?.deviceId,
        () => dialog.device?.id,
        () => dialog.deviceId,
        () => dialog.getAttribute?.('device-id'),
        () => dialog.dataset?.deviceId,
        () => {
            // Try to find device ID in dialog content
            const content = dialog.shadowRoot?.querySelector('.content');
            if (content) {
                const deviceInfo = content.querySelector('[device-id]');
                return deviceInfo?.getAttribute('device-id');
            }
        }
    ];

    for (const method of methods) {
        try {
            const deviceId = method();
            if (deviceId) {
                debugLog('Entity Notes: Found device ID: ' + deviceId);
                return deviceId;
            }
        } catch (e) {
            // Continue to next method
        }
    }

    debugLog('Entity Notes: No device ID found');
    return null;
}

function injectNotesIntoDeviceDialog(dialog) {
    if (!(window.entityNotes.enableDeviceNotes || window.entityNotes.enableDeviceTypeNotes)) {
        debugLog('Entity Notes: Device notes disabled in config');
        return;
    }

    debugLog('Entity Notes: Attempting to inject notes into device dialog');

    if (!dialog || !dialog.shadowRoot) {
        debugLog('Entity Notes: No device dialog or shadowRoot found');
        return;
    }

    const deviceId = findDeviceId(dialog);
    if (!deviceId) {
        debugLog('Entity Notes: No device ID found for dialog');
        return;
    }

    // For DIALOG-DEVICE-REGISTRY-DETAIL, we need to look inside the nested HA-DIALOG
    let targetDialog = dialog;
    if (dialog.tagName === 'DIALOG-DEVICE-REGISTRY-DETAIL') {
        const nestedDialog = dialog.shadowRoot.querySelector('ha-dialog');
        if (nestedDialog) {
            debugLog('Entity Notes: Found nested HA-DIALOG in DIALOG-DEVICE-REGISTRY-DETAIL');
            targetDialog = nestedDialog;
        }
    }

    // Check if already injected for this specific device (use ID like entity injection does)
    if (dialog._entityNotesDeviceInjectedFor === deviceId) {
        debugLog('Entity Notes: Device notes already injected for device: ' + deviceId);
        return;
    }

    const contentArea = findDialogContentArea(targetDialog) ||
        // Fallback: also try the light DOM of targetDialog (no shadow root)
        (() => {
            const selectors = ['.content', '.mdc-dialog__content', '[slot="content"]', '.dialog-content', 'ha-dialog-content', '.body'];
            for (const s of selectors) {
                const el = targetDialog.querySelector?.(s);
                if (el) {
                    debugLog('Entity Notes: Found device dialog content area (light DOM) with selector: ' + s);
                    return el;
                }
            }
            return null;
        })();

    if (!contentArea) {
        debugLog('Entity Notes: No content area found in device dialog');
        if (window.entityNotes.debug) {
            debugLog('Entity Notes: Target dialog tag: ' + targetDialog.tagName);
            if (targetDialog.shadowRoot) {
                debugLog('Entity Notes: Target dialog shadowRoot children: ' + Array.from(targetDialog.shadowRoot.children).map(c => c.tagName).join(', '));
            }
        }
        return;
    }

    for (const card of contentArea.querySelectorAll('entity-notes-card')) card.remove();
    for (const type of enabledDeviceNoteTypes()) {
        const notesCard = document.createElement('entity-notes-card');
        notesCard.setAttribute('device-id', deviceId);
        notesCard.setAttribute('type', type);
        contentArea.appendChild(notesCard);
        setTimeout(() => notesCard.loadNote(), 100);
    }
    dialog._entityNotesDeviceInjectedFor = deviceId;
}

// ---------------------------------------------------------------------------
// Device page injection
//
// The device page (ha-config-device-page) is nested inside other shadow roots
// (ha-panel-config and below), so the shared dialog observer — which watches
// home-assistant's own shadow root, where HA appends dialogs — cannot see it
// mount. Instead we search the config panel's shadow tree when the route
// changes (HA fires 'location-changed' on the window for every navigation),
// with a light interval as a safety net for initial loads and missed events.
// ---------------------------------------------------------------------------

function enabledDeviceNoteTypes() {
    return [window.entityNotes.enableDeviceNotes && 'device', window.entityNotes.enableDeviceTypeNotes && 'device_type'].filter(Boolean);
}

function devicePageDisplayEnabled() {
    return !!((window.entityNotes.enableDeviceNotes || window.entityNotes.enableDeviceTypeNotes) && window.entityNotes.showNoteOnDevicePage);
}

function findDevicePage() {
    if (!devicePageDisplayEnabled()) return null;

    const ha = document.querySelector('home-assistant');
    const main = ha?.shadowRoot?.querySelector('home-assistant-main');
    const mainRoot = main?.shadowRoot || ha?.shadowRoot;
    if (!mainRoot) return null;

    // Search for the page element directly. The panel chain between the main
    // layout and the device page has changed shape across HA releases (panel
    // wrappers that render without their own shadow root, Web Awesome drawer
    // wrappers), but a light-DOM query on the main layout's shadow root
    // matches the page tag in every observed layout.
    return mainRoot.querySelector('ha-config-device-page')
        || ha?.shadowRoot?.querySelector('ha-config-device-page')
        || null;
}

function findDevicePageAnchor(page) {
    // The page may render into its own shadow root or directly into the light
    // DOM (some HA panel/page elements do); query whichever holds the content.
    const scope = page?.shadowRoot || page;
    if (!scope) return null;

    // Preferred: above the device info card, so the note sits at the top of
    // the info column on both wide and narrow layouts.
    const infoCard = scope.querySelector('ha-device-info-card');
    if (infoCard?.parentElement) {
        return { parent: infoCard.parentElement, before: infoCard };
    }

    // Fallbacks for HA versions with a different page layout.
    const container = scope.querySelector('.column, .columns, .content');
    if (container) {
        return { parent: container, before: container.firstChild };
    }

    return null;
}

function insertDevicePageNote(page, anchor, deviceId, type) {
    const notesCard = document.createElement('entity-notes-card');
    notesCard.setAttribute('device-id', deviceId);
    notesCard.setAttribute('type', type);
    notesCard.setAttribute('context', 'device-page');
    notesCard._entityNotesPage = page;
    anchor.parent.insertBefore(notesCard, anchor.before);
    setTimeout(() => notesCard.loadNote(), 100);
}

function injectNotesIntoDevicePage(page) {
    if (!page) return;
    if (!devicePageDisplayEnabled()) return;

    // Give up quietly if the page layout is never recognised, so we stop
    // retrying on every render. The pencil dialog still works as before.
    if (page._entityNotesPageUnsupported) return;

    // The page element is reused across devices; the flag is keyed to the
    // device ID so navigating between devices re-injects instead of skipping.
    // A page whose device ID is not assigned yet is retried instead: comparing
    // undefined to undefined here would otherwise park the page forever.
    const deviceId = page.deviceId;
    if (deviceId && page._entityNotesPageInjectedFor === deviceId) {
        // The flag only proves we injected once: HA re-renders can wipe the
        // card out of the page. Restore it instead of skipping.
        const scope = page.shadowRoot || page;
        const missingTypes = enabledDeviceNoteTypes().filter(type => !scope.querySelector(`entity-notes-card[type="${type}"]`));
        if (!missingTypes.length) return;
        const anchor = findDevicePageAnchor(page);
        if (!anchor) return;
        // Restore only missing sections: preserve a surviving editor's draft.
        for (const type of missingTypes) insertDevicePageNote(page, anchor, deviceId, type);
        return;
    }

    const anchor = deviceId ? findDevicePageAnchor(page) : null;
    if (!deviceId || !anchor) {
        page._entityNotesPageAttempts = (page._entityNotesPageAttempts || 0) + 1;
        if (page._entityNotesPageAttempts >= 10) {
            debugLog('Entity Notes: Device page layout not recognised; stopping device page injection');
            page._entityNotesPageUnsupported = true;
        } else {
            // The page element mounts before its content and device ID are
            // ready; keep retrying so a quiet page cannot get stuck.
            setTimeout(() => injectNotesIntoDevicePage(page), 250);
        }
        return;
    }

    const scope = page.shadowRoot || page;
    for (const card of scope.querySelectorAll('entity-notes-card')) card.remove();
    for (const type of enabledDeviceNoteTypes()) {
        insertDevicePageNote(page, anchor, deviceId, type);
    }
    page._entityNotesPageInjectedFor = deviceId;
}

function watchDevicePage(page) {
    if (!page) return;
    if (page._entityNotesPageWatcher) {
        // Already watching. Re-run the injection check so the periodic poll
        // restores a card if an HA re-render removed it.
        injectNotesIntoDevicePage(page);
        return;
    }
    page._entityNotesPageWatcher = true;
    debugLog('Entity Notes: Watching device page for injection');

    let observedRoot = null;
    const attach = () => {
        // Observe the shadow root when the page has one; otherwise the page
        // element itself (light-DOM rendering).
        const target = page.shadowRoot || page;
        if (target !== observedRoot) {
            if (page._entityNotesPageObserver) page._entityNotesPageObserver.disconnect();
            observedRoot = target;
            const pageObserver = new MutationObserver(() => {
                if (!devicePageDisplayEnabled()) return;
                // Clear the stale flag when the page element has been reused
                // for a different device, so the card re-injects with the new
                // device ID.
                if (page._entityNotesPageInjectedFor && page._entityNotesPageInjectedFor !== page.deviceId) {
                    delete page._entityNotesPageInjectedFor;
                }
                injectNotesIntoDevicePage(page);
            });
            page._entityNotesPageObserver = pageObserver;
            pageObserver.observe(target, { childList: true, subtree: true });
        }
        // Also retry injection here: the content may render after the first
        // attempt, and a quiet page may not re-render on its own.
        injectNotesIntoDevicePage(page);
    };

    // The shadow root and its content render asynchronously after the page
    // element appears; retry until the anchor exists.
    attach();
    [100, 500, 1500].forEach(delay => setTimeout(attach, delay));
}

function checkDevicePage() {
    if (!devicePageDisplayEnabled()) return;
    const page = findDevicePage();
    if (page) watchDevicePage(page);
}

function setupDialogObserver() {
    debugLog('Entity Notes: Setting up dialog observer');

    if (window.entityNotes.observer) {
        debugLog('Entity Notes: Disconnecting existing observer before setup');
        window.entityNotes.observer.disconnect();
    }

    const homeAssistant = document.querySelector('home-assistant');
    if (!homeAssistant?.shadowRoot) {
        debugLog('Entity Notes: Home Assistant shadow root not found, retrying in 1 second...');
        setTimeout(setupDialogObserver, 1000);
        return;
    }

    // Observer specifically for Home Assistant shadow DOM
    const observer = new MutationObserver((mutations) => {
        mutations.forEach((mutation) => {
            mutation.addedNodes.forEach((node) => {
                if (node.nodeType === 1) {
                    debugLog('Entity Notes: Node added to shadow DOM: ' + node.tagName);

                    // Check if this is a more-info dialog (entity)
                    if (node.tagName === 'HA-MORE-INFO-DIALOG') {
                        debugLog('Entity Notes: More-info dialog detected');

                        // Try injection with multiple delays to ensure dialog is fully loaded
                        [100, 300, 600, 1000].forEach(delay => {
                            setTimeout(() => {
                                debugLog('Entity Notes: Attempting entity injection after ' + delay + 'ms delay');
                                injectNotesIntoDialog(node);
                            }, delay);
                        });
                    }

                    // Check if this is a device registry detail dialog (device settings)
                    if ((window.entityNotes.enableDeviceNotes || window.entityNotes.enableDeviceTypeNotes) && node.tagName === 'DIALOG-DEVICE-REGISTRY-DETAIL') {
                        debugLog('Entity Notes: Device registry detail dialog detected');

                        // Try injection with multiple delays
                        [100, 300, 600, 1000].forEach(delay => {
                            setTimeout(() => {
                                debugLog('Entity Notes: Attempting device injection after ' + delay + 'ms delay');
                                injectNotesIntoDeviceDialog(node);
                            }, delay);
                        });
                    }

                    // Check if this is a device info dialog
                    if ((window.entityNotes.enableDeviceNotes || window.entityNotes.enableDeviceTypeNotes) && node.tagName === 'HA-DIALOG') {
                        // Device dialogs are typically ha-dialog elements
                        // We need to check if they contain device info
                        debugLog('Entity Notes: HA-Dialog detected, checking if it is a device dialog');

                        // Try injection with multiple delays
                        [100, 300, 600, 1000].forEach(delay => {
                            setTimeout(() => {
                                debugLog('Entity Notes: Attempting device injection after ' + delay + 'ms delay');
                                injectNotesIntoDeviceDialog(node);
                            }, delay);
                        });
                    }

                    // Also check for nested dialogs
                    const nestedEntityDialogs = node.querySelectorAll?.('ha-more-info-dialog');
                    nestedEntityDialogs?.forEach(dialog => {
                        debugLog('Entity Notes: Found nested entity dialog');
                        [100, 300, 600].forEach(delay => {
                            setTimeout(() => injectNotesIntoDialog(dialog), delay);
                        });
                    });

                    if (window.entityNotes.enableDeviceNotes || window.entityNotes.enableDeviceTypeNotes) {
                        const nestedDeviceDialogs = node.querySelectorAll?.('ha-dialog');
                        nestedDeviceDialogs?.forEach(dialog => {
                            debugLog('Entity Notes: Found nested ha-dialog');
                            [100, 300, 600].forEach(delay => {
                                setTimeout(() => injectNotesIntoDeviceDialog(dialog), delay);
                            });
                        });
                    }
                }
            });
        });
    });

    // HA 2026.4+: ha-more-info-dialog is a persistent element that is never
    // removed from the DOM. HA fires 'hass-more-info' each time a dialog opens,
    // so we listen for that instead of relying on MutationObserver node additions.
    if (!window.entityNotes.listenersAdded) {
        window.addEventListener('hass-more-info', (event) => {
            debugLog('Entity Notes: hass-more-info event detected for entity: ' + event.detail?.entityId);
            const ha = document.querySelector('home-assistant');
            const dialog = ha?.shadowRoot?.querySelector('ha-more-info-dialog');
            if (!dialog) return;
            // Clear the per-entity flag so injection runs fresh for the new entity
            delete dialog._entityNotesInjectedFor;
            [200, 500, 1000, 2000].forEach(delay => {
                setTimeout(() => injectNotesIntoDialog(dialog), delay);
            });
        }, true);
        infoLog('Entity Notes: hass-more-info listener registered');

        // Device dialogs are also persistent (reused across navigations). HA fires
        // 'show-dialog' each time a dialog is opened, so we listen for the device
        // registry detail dialog tag to detect navigation between devices.
        if (window.entityNotes.enableDeviceNotes || window.entityNotes.enableDeviceTypeNotes) {
            window.addEventListener('show-dialog', (event) => {
                if (event.detail?.dialogTag !== 'dialog-device-registry-detail') return;
                debugLog('Entity Notes: show-dialog event detected for device registry detail');
                const ha = document.querySelector('home-assistant');
                const dialog = ha?.shadowRoot?.querySelector('dialog-device-registry-detail');
                if (!dialog) return;
                // Clear the per-device flag so injection runs fresh for the new device
                delete dialog._entityNotesDeviceInjectedFor;
                [200, 500, 1000, 2000].forEach(delay => {
                    setTimeout(() => injectNotesIntoDeviceDialog(dialog), delay);
                });
            }, true);
            infoLog('Entity Notes: show-dialog listener registered for device notes');
        }

        // Device pages are not dialogs, so HA never fires show-dialog for them.
        // Every navigation fires 'location-changed' on the window; search for a
        // mounted device page after short delays so its content can render.
        window.addEventListener('location-changed', () => {
            debugLog('Entity Notes: location-changed event detected; checking for device page');
            [200, 600, 1500].forEach(delay => setTimeout(checkDevicePage, delay));
        }, true);
        infoLog('Entity Notes: location-changed listener registered for device notes');

        // Safety net for direct loads on a device URL and any missed navigation
        // events (e.g. browser back/forward).
        window.entityNotes.devicePageTimer = setInterval(checkDevicePage, 2000);

        window.entityNotes.listenersAdded = true;
    }

    // Observe the Home Assistant shadow root (where dialogs are actually created)
    debugLog('Entity Notes: Observing home-assistant shadow root');
    observer.observe(homeAssistant.shadowRoot, {
        childList: true,
        subtree: true
    });

    // Also check for existing dialogs in shadow root
    const existingEntityDialogs = homeAssistant.shadowRoot.querySelectorAll('ha-more-info-dialog');
    if (existingEntityDialogs.length > 0) {
        debugLog('Entity Notes: Found existing entity dialogs in shadow root: ' + existingEntityDialogs.length);
        existingEntityDialogs.forEach(dialog => {
            setTimeout(() => injectNotesIntoDialog(dialog), 100);
        });
    }

    if (window.entityNotes.enableDeviceNotes || window.entityNotes.enableDeviceTypeNotes) {
        // Check for device registry detail dialogs
        const existingDeviceRegistryDialogs = homeAssistant.shadowRoot.querySelectorAll('dialog-device-registry-detail');
        if (existingDeviceRegistryDialogs.length > 0) {
            debugLog('Entity Notes: Found existing device registry dialogs in shadow root: ' + existingDeviceRegistryDialogs.length);
            existingDeviceRegistryDialogs.forEach(dialog => {
                setTimeout(() => injectNotesIntoDeviceDialog(dialog), 100);
            });
        }

        // Check for general ha-dialog elements
        const existingDeviceDialogs = homeAssistant.shadowRoot.querySelectorAll('ha-dialog');
        if (existingDeviceDialogs.length > 0) {
            debugLog('Entity Notes: Found existing ha-dialogs in shadow root: ' + existingDeviceDialogs.length);
            existingDeviceDialogs.forEach(dialog => {
                setTimeout(() => injectNotesIntoDeviceDialog(dialog), 100);
            });
        }
    }

    window.entityNotes.observer = observer;
    infoLog('Entity Notes: Observer setup complete');
}

// Initialize when DOM is ready
function initialize() {
    debugLog('Entity Notes: Initializing...');
    setupDialogObserver();

    // Device pages mount deep inside the config panel rather than under the
    // home-assistant shadow root, so check for one that may already be open.
    // Repeat calls are harmless: the watcher and injection flag deduplicate.
    [200, 1000, 3000].forEach(delay => setTimeout(checkDevicePage, delay));

    // Try to inject into any existing dialogs in shadow DOM
    const homeAssistant = document.querySelector('home-assistant');
    if (homeAssistant?.shadowRoot) {
        const existingEntityDialogs = homeAssistant.shadowRoot.querySelectorAll('ha-more-info-dialog');
        debugLog('Entity Notes: Found existing entity dialogs during init: ' + existingEntityDialogs.length);
        existingEntityDialogs.forEach(dialog => {
            setTimeout(() => injectNotesIntoDialog(dialog), 100);
        });

        if (window.entityNotes.enableDeviceNotes || window.entityNotes.enableDeviceTypeNotes) {
            // Check for device registry detail dialogs
            const existingDeviceRegistryDialogs = homeAssistant.shadowRoot.querySelectorAll('dialog-device-registry-detail');
            debugLog('Entity Notes: Found existing device registry dialogs during init: ' + existingDeviceRegistryDialogs.length);
            existingDeviceRegistryDialogs.forEach(dialog => {
                setTimeout(() => injectNotesIntoDeviceDialog(dialog), 100);
            });

            // Check for general ha-dialog elements
            const existingDeviceDialogs = homeAssistant.shadowRoot.querySelectorAll('ha-dialog');
            debugLog('Entity Notes: Found existing device dialogs during init: ' + existingDeviceDialogs.length);
            existingDeviceDialogs.forEach(dialog => {
                setTimeout(() => injectNotesIntoDeviceDialog(dialog), 100);
            });
        }
    }

    debugLog('Entity Notes: Initialization complete');
}

// Frontend modules can load before HA has populated the current user.
async function startEntityNotes(attempt = 0) {
    const hass = document.querySelector('home-assistant')?.hass;
    if (!hass?.user) {
        if (attempt < 60) setTimeout(() => startEntityNotes(attempt + 1), 1000);
        return;
    }
    if (!hass.user.is_admin || window.entityNotes.observer) return;

    try {
        const settings = await hass.callApi('GET', 'entity_notes/config');
        Object.assign(window.entityNotes, settings);
        initialize();
    } catch (error) {
        if ([401, 403].includes(error?.status_code ?? error?.status)) return;
        if (attempt < 5) {
            setTimeout(() => startEntityNotes(attempt + 1), 2000);
            return;
        }
        console.warn('Entity Notes: Editor unavailable. Reload to retry.');
    }
}

if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => startEntityNotes(), {once: true});
} else {
    startEntityNotes();
}
