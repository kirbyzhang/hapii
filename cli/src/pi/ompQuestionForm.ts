import { parseFragment, type DefaultTreeAdapterTypes } from 'parse5';

type Element = DefaultTreeAdapterTypes.Element;
type ChildNode = DefaultTreeAdapterTypes.ChildNode;
type AnswerValue = string | number | string[];
type Answers = Record<string, { answers: string[] }>;

type Question = {
    id: string;
    question: string;
    required: boolean;
    multiple: boolean;
    options: { label: string }[];
    isOther?: boolean;
    selected?: string[];
    placeholder?: string;
    prefill?: string;
    inputType?: 'editor';
};

export type OmpQuestionForm = {
    questions: Question[];
    encodeAnswers(answers: Answers): Record<string, AnswerValue> | null;
};

type Control = { element: Element; fieldset: Element | undefined; caption: string };
type Choice = { label: string; plainLabel?: string; value: string; checked: boolean; disabled: boolean };
type Field = {
    name: string;
    question: Question;
    // undefined means an optional choice contributes nothing to the form.
    encode: (answer: string[]) => { value?: AnswerValue } | null;
};

const MAX_FORM_LENGTH = 32_768;
const MAX_ELEMENTS = 256;
const MAX_FIELDS = 20;
const MAX_OPTIONS = 32;
const MAX_TEXT = 4096;
const OTHER = 'None of the above'; // RequestUserInput's wire label for its own Other option.
const NOTE_PREFIX = 'user_note: ';
const CONTROL_TAGS = new Set(['input', 'textarea', 'select']);
const ALLOWED_TAGS = new Set([
    'form', 'fieldset', 'legend', 'label', 'input', 'textarea', 'select', 'option', 'optgroup', 'button',
    'div', 'p', 'span', 'strong', 'b', 'em', 'i', 'small', 'code', 'pre', 'kbd', 'samp', 'mark', 'a',
    'br', 'hr', 'ul', 'ol', 'li', 'dl', 'dt', 'dd', 'section', 'article', 'header', 'footer',
    'table', 'thead', 'tbody', 'tr', 'th', 'td', 'caption', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
]);
const BLOCK_TAGS = new Set(['div', 'p', 'br', 'hr', 'li', 'dt', 'dd', 'tr', 'section', 'article', 'pre', 'header', 'footer',
    'h1', 'h2', 'h3', 'h4', 'h5', 'h6']);
const UNSUPPORTED_ATTRIBUTES = new Set([
    'src', 'srcset', 'href', 'background', 'poster', 'ping', 'action', 'formaction', 'form',
    'formnovalidate', 'novalidate', 'style', 'pattern', 'step', 'readonly', 'contenteditable', 'hidden',
]);

function isElement(node: ChildNode): node is Element {
    return 'tagName' in node;
}

function attr(node: Element, name: string): string | undefined {
    return node.attrs.find((attribute) => attribute.name === name)?.value;
}

function typeOf(node: Element): string {
    return node.tagName === 'input' ? (attr(node, 'type') ?? 'text').toLowerCase() : node.tagName;
}

/** Links are projected into plain question text, never rendered as native HTML. */
function safeHttpUrl(href: string | undefined): string | null {
    if (!href || href.length > MAX_TEXT || /[\p{Cc}\p{Bidi_Control}]/u.test(href)) return null;
    try {
        const url = new URL(href);
        return (url.protocol === 'https:' || url.protocol === 'http:') && !url.username && !url.password
            ? url.href : null;
    } catch { return null; }
}

function safeLinkHref(element: Element): string | null {
    return safeHttpUrl(attr(element, 'href'));
}

function linkDescription(element: Element, label: string): string {
    const href = element.tagName === 'a' ? safeLinkHref(element) : null;
    return href && safeHttpUrl(displayText(label)) !== href ? ` (${href})` : '';
}

function textContent(el: Element, skipControls = false, includeLinks = true): string {
    const text = el.childNodes.map((child) => {
        if (child.nodeName === '#text' && 'value' in child) return child.value;
        if (!isElement(child)) return '';
        if (skipControls && CONTROL_TAGS.has(child.tagName)) return '';
        return child.tagName === 'br' ? '\n' : textContent(child, skipControls, includeLinks);
    }).join('');
    return includeLinks ? text + linkDescription(el, text) : text;
}

function displayText(text: string): string {
    return text.replace(/\s+/gu, ' ').trim().slice(0, MAX_TEXT);
}

function collectElements(form: Element): Element[] | null {
    const result: Element[] = [];
    const todo = [form];
    while (todo.length > 0) {
        const element = todo.pop()!;
        if (result.length >= MAX_ELEMENTS || !ALLOWED_TAGS.has(element.tagName)
            || element.namespaceURI !== 'http://www.w3.org/1999/xhtml'
            || element.attrs.some(({ name, namespace }) => namespace || name.startsWith('on')
                || (UNSUPPORTED_ATTRIBUTES.has(name) && !(name === 'href' && element.tagName === 'a' && safeLinkHref(element))))
            || (element.tagName === 'fieldset' || element.tagName === 'optgroup') && attr(element, 'disabled') !== undefined) {
            return null;
        }
        result.push(element);
        todo.push(...element.childNodes.filter(isElement).reverse());
    }
    return result;
}

function collectControls(form: Element, labels: ReadonlySet<Element>): { controls: Control[]; tail: string } {
    const controls: Control[] = [];
    let text = '';
    const walk = (child: ChildNode, fieldset?: Element, skipText = false): void => {
        if (child.nodeName === '#text' && 'value' in child) {
            if (!skipText) text += child.value;
            return;
        }
        if (!isElement(child)) return;
        if (CONTROL_TAGS.has(child.tagName)) {
            controls.push({ element: child, fieldset, caption: displayText(text) });
            if (typeOf(child) !== 'hidden') text = '';
            return;
        }
        if (child.tagName === 'legend' || child.tagName === 'button') return;
        const quiet = skipText || labels.has(child);
        if (!quiet && BLOCK_TAGS.has(child.tagName)) text += ' ';
        for (const nested of child.childNodes) {
            walk(nested, child.tagName === 'fieldset' ? child : fieldset, quiet);
        }
        if (!quiet && child.tagName === 'a') text += linkDescription(child, textContent(child, false, false));
        if (!quiet && BLOCK_TAGS.has(child.tagName)) text += ' ';
    };
    walk(form);
    return { controls, tail: displayText(text) };
}

function namesControl(name: string | undefined): name is string {
    return Boolean(name && name.trim() === name && name.length <= 128 && !/\s|[\x00-\x1f]/u.test(name)
        && name !== '__proto__' && name !== 'constructor' && name !== 'prototype');
}

function numericAttribute(element: Element, attrName: string): number | undefined {
    const value = attr(element, attrName);
    if (value === undefined) return undefined;
    return value.trim() ? Number(value) : Number.NaN;
}

function textField(element: Element, name: string, question: Question): Field | null {
    const type = typeOf(element);
    const numeric = type === 'number' || type === 'range';
    const multiline = type === 'textarea';
    if ((!numeric && !['textarea', 'text', 'search', 'tel', 'email', 'url'].includes(type))
        || attr(element, 'disabled') !== undefined
        || /password|one-time-code/i.test(attr(element, 'autocomplete') ?? '')) return null;
    const value = multiline ? textContent(element) : attr(element, 'value') ?? '';
    const min = numericAttribute(element, 'min');
    const max = numericAttribute(element, 'max');
    const minLength = numericAttribute(element, 'minlength');
    const maxLength = numericAttribute(element, 'maxlength');
    const lengthInvalid = (size: number | undefined) => size !== undefined && (!Number.isInteger(size) || size < 0);
    if (value.length > MAX_TEXT || lengthInvalid(minLength) || lengthInvalid(maxLength)
        || (min !== undefined && (!numeric || !Number.isFinite(min)))
        || (max !== undefined && (!numeric || !Number.isFinite(max)))
        || (min !== undefined && max !== undefined && min > max)
        || (minLength !== undefined && maxLength !== undefined && minLength > maxLength)) return null;
    question.prefill = value;
    const placeholder = attr(element, 'placeholder');
    if (placeholder) question.placeholder = displayText(placeholder);
    if (multiline) question.inputType = 'editor';
    return { name, question, encode: (answers) => {
        if (answers.length > 1 || answers.some((answer) => !answer.startsWith(NOTE_PREFIX))) return null;
        const text = answers[0]?.slice(NOTE_PREFIX.length) ?? '';
        const trimmed = text.trim();
        if (text.length > MAX_TEXT || (!multiline && /[\r\n]/u.test(text))) return null;
        if (!trimmed) return question.required ? null : { value: text };
        let value: string | number = text;
        if (numeric) {
            const number = Number(text);
            if (!Number.isFinite(number) || (min !== undefined && number < min) || (max !== undefined && number > max)) return null;
            value = number;
        }
        const length = String(value).length;
        if ((minLength !== undefined && length < minLength) || (maxLength !== undefined && length > maxLength)) return null;
        if (type === 'email' && !/^[^\s@]+@[^\s@]+$/u.test(text)) return null;
        if (type === 'url' && !URL.canParse(text)) return null;
        return { value };
    } };
}

function choiceField(name: string, question: Question, choices: Choice[], type: string, multiSelect: boolean, hiddenValue?: string): Field | null {
    const optionValues = new Set(choices.map(({ value }) => value));
    if (choices.length === 0 || choices.length > MAX_OPTIONS
        || optionValues.size !== choices.length
        || choices.some(({ value }) => value.length > MAX_TEXT)) return null;
    const enabled = choices.filter((choice) => !choice.disabled);
    if (enabled.length === 0 || new Set(enabled.map(({ label }) => label)).size !== enabled.length
        || enabled.some(({ label }) => label.startsWith(NOTE_PREFIX))) return null;
    const multiple = (type === 'checkbox' || multiSelect) && choices.length > 1;
    const allowsOther = type !== 'select' && choices.length > 1
        && !choices.some(({ label, plainLabel = label }) => /^other\b/iu.test(plainLabel) || plainLabel === OTHER);
    const valueByLabel = new Map(enabled.map(({ label, value }) => [label, value]));
    const checked = enabled.filter((choice) => choice.checked);
    const selected = type === 'select' && !multiSelect && !choices.some((choice) => choice.checked)
        ? enabled.slice(0, 1)
        : multiple ? checked : checked.slice(0, 1);
    question.multiple = multiple;
    question.options = enabled.map(({ label }) => ({ label }));
    if (allowsOther) question.isOther = true;
    if (selected.length > 0) question.selected = selected.map(({ label }) => label);

    return { name, question, encode: (answers) => {
        if (answers.length > choices.length + 2) return null;
        const picked = new Set<string>();
        let other = false;
        let note: string | undefined;
        for (const answer of answers) {
            const value = valueByLabel.get(answer);
            if (value !== undefined) {
                if (picked.has(value)) return null;
                picked.add(value);
            } else if (allowsOther && answer === OTHER && !other) {
                other = true;
            } else if (allowsOther && answer.startsWith(NOTE_PREFIX) && note === undefined) {
                note = answer.slice(NOTE_PREFIX.length).trim();
            } else {
                return null;
            }
        }
        if (other ? !note || note.length > MAX_TEXT : note !== undefined) return null;
        // Native RPC treats known values as selections, rejects disabled/duplicate
        // values, and drops same-name hidden sentinels from array answers. Keep
        // those ambiguous Other answers pending instead of reporting success.
        if (note !== undefined && (optionValues.has(note) || (multiple && note === hiddenValue))) return null;
        const values = enabled.filter(({ value }) => picked.has(value)).map(({ value }) => value);
        if (note !== undefined) values.push(note);
        if ((values.length === 0 && question.required) || (!multiple && values.length > 1)) return null;
        return { value: multiple ? values : values[0] };
    } };
}

export function parseOmpQuestionForm(html: string): OmpQuestionForm | null {
    if (html.length > MAX_FORM_LENGTH) return null;
    const doc = parseFragment(html);
    const roots = doc.childNodes.filter(isElement);
    if (roots.length !== 1 || roots[0]?.tagName !== 'form') return null;
    const form = roots[0];
    const elements = collectElements(form);
    if (!elements) return null;

    const targets = new Map<string, Element>();
    for (const element of elements) {
        const id = attr(element, 'id');
        if (!id) continue;
        if (targets.has(id)) return null;
        targets.set(id, element);
    }
    const labels = new Map<Element, Element>();
    for (const element of elements) {
        if (element.tagName !== 'label') continue;
        const target = attr(element, 'for');
        let control = target === undefined ? undefined : targets.get(target);
        if (target === undefined) {
            control = elements.find((candidate) => {
                if (!CONTROL_TAGS.has(candidate.tagName)) return false;
                let parent = candidate.parentNode;
                while (parent && parent !== form) {
                    if (parent === element) return true;
                    parent = 'parentNode' in parent ? parent.parentNode : null;
                }
                return false;
            });
        }
        if (control && CONTROL_TAGS.has(control.tagName) && !labels.has(control)) labels.set(control, element);
    }
    const labelOf = (element: Element, includeLinks = true) => {
        const label = labels.get(element);
        return displayText((label ? textContent(label, true, includeLinks) : undefined)
            || attr(element, 'aria-label') || attr(element, 'title') || '');
    };
    const { controls, tail } = collectControls(form, new Set(labels.values()));
    const hidden = new Map<string, string>();
    const groups = new Map<string, Control[]>();
    for (const control of controls) {
        const { element } = control;
        const type = typeOf(element);
        if (['button', 'submit', 'reset'].includes(type)) continue;
        const name = attr(element, 'name');
        if (!namesControl(name)) return null;
        if (type === 'hidden') {
            if (hidden.has(name)) return null;
            hidden.set(name, attr(element, 'value') ?? '');
            continue;
        }
        const group = groups.get(name);
        if (group) {
            if ((type !== 'radio' && type !== 'checkbox') || typeOf(group[0]!.element) !== type
                || group[0]!.fieldset !== control.fieldset) return null;
            group.push(control);
        } else {
            groups.set(name, [control]);
        }
    }
    if (groups.size === 0 || groups.size > MAX_FIELDS) return null;
    const fields: Field[] = [];
    for (const [name, group] of groups) {
        const { element, fieldset } = group[0]!;
        const type = typeOf(element);
        const choiceGroup = type === 'radio' || type === 'checkbox';
        const legend = fieldset?.childNodes.filter(isElement).find((child) => child.tagName === 'legend');
        const ownLabel = !choiceGroup || group.length === 1 ? labelOf(element) : '';
        const prompt = [...new Set([legend ? displayText(textContent(legend)) : '',
            ...group.map(({ caption }) => caption), ownLabel,
            fields.length === groups.size - 1 ? tail : ''].filter(Boolean))].join('\n\n');
        const question: Question = {
            id: 'q' + fields.length,
            question: prompt || name,
            required: group.some(({ element: field }) => attr(field, 'required') !== undefined),
            multiple: false,
            options: [],
        };
        let field: Field | null;
        if (type === 'select') {
            if (attr(element, 'disabled') !== undefined) return null;
            const children = element.childNodes.filter(isElement);
            const choices = children.flatMap((child) => child.tagName === 'optgroup' ? child.childNodes.filter(isElement) : [child])
                .map((option) => {
                    const label = displayText(textContent(option));
                    return { label: label || '(empty)', value: attr(option, 'value') ?? label,
                        checked: attr(option, 'selected') !== undefined, disabled: attr(option, 'disabled') !== undefined };
                });
            field = choiceField(name, question, choices, type, attr(element, 'multiple') !== undefined, hidden.get(name));
        } else if (choiceGroup) {
            field = choiceField(name, question, group.map(({ element: option }) => ({
                label: labelOf(option) || displayText(attr(option, 'value') ?? name) || name,
                plainLabel: labelOf(option, false) || displayText(attr(option, 'value') ?? name) || name,
                value: attr(option, 'value') ?? 'on',
                checked: attr(option, 'checked') !== undefined,
                disabled: attr(option, 'disabled') !== undefined,
            })), type, false, hidden.get(name));
        } else {
            field = textField(element, name, question);
        }
        if (!field) return null;
        fields.push(field);
    }

    const questions = fields.map(({ question }) => question);
    const questionIds = new Set(questions.map(({ id }) => id));
    return { questions, encodeAnswers: (answers) => {
        if (Object.keys(answers).some((id) => !questionIds.has(id))) return null;
        const encoded: Record<string, AnswerValue> = Object.create(null);
        for (const [name, value] of hidden) encoded[name] = value;
        for (const field of fields) {
            const entry = field.encode(answers[field.question.id]?.answers ?? []);
            if (!entry) return null;
            if (entry.value !== undefined) encoded[field.name] = entry.value;
        }
        return encoded;
    } };
}
