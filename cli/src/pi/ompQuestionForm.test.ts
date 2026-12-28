import { describe, expect, it } from 'vitest';
import { parseOmpQuestionForm } from './ompQuestionForm';

describe('parseOmpQuestionForm', () => {
    it('keeps safe explanatory links as text without changing native approval values or defaults', () => {
        const form = parseOmpQuestionForm(`<form>
            <p>Review <a href="https://learn.microsoft.com/en-us/sysinternals/downloads/procdump">Microsoft ProcDump</a>.</p>
            <fieldset><legend>Approved collector?</legend>
                <label><input type="radio" name="approved_native_collector" value="yes">Approved</label>
                <label><input type="radio" name="approved_native_collector" value="no" checked>Not approved</label>
            </fieldset>
        </form>`);
        expect(form).not.toBeNull();
        expect(form?.questions[0]).toMatchObject({
            question: expect.stringContaining('Microsoft ProcDump (https://learn.microsoft.com/en-us/sysinternals/downloads/procdump)'),
            options: [{ label: 'Approved' }, { label: 'Not approved' }], selected: ['Not approved'],
        });
        expect(JSON.stringify(form?.questions)).not.toContain('<a');
        expect(form?.encodeAnswers({ q0: { answers: ['Not approved'] } }))
            .toEqual({ approved_native_collector: 'no' });
        expect(form?.encodeAnswers({ q0: { answers: ['Approved'] } }))
            .toEqual({ approved_native_collector: 'yes' });
    });

    it('preserves links inside legends and labels, and does not repeat a URL label', () => {
        const form = parseOmpQuestionForm(`<form>
            <fieldset><legend>Review <a href="https://example.test/guide">guide</a></legend>
                <label><input name="answer" type="radio" value="safe">Use <a href="https://example.test/docs?a=1&amp;b=2">documentation</a></label>
                <label><input name="answer" type="radio" value="stop" checked>Stop</label>
            </fieldset>
            <p><a href="https://example.test/">https://example.test/</a></p>
        </form>`);
        const question = form?.questions[0];
        expect(question?.question).toContain('guide (https://example.test/guide)');
        expect(question?.question.match(/https:\/\/example\.test\/(?!guide)/g)).toHaveLength(1);
        expect(question?.options[0]?.label).toBe('Use documentation (https://example.test/docs?a=1&b=2)');
        expect(form?.encodeAnswers({ q0: { answers: [question!.options[0]!.label] } })).toEqual({ answer: 'safe' });
    });

    it('does not add custom Other answers when a native Other option is decorated with a link', () => {
        const form = parseOmpQuestionForm(`<form><fieldset><legend>Choose</legend>
            <label><input name="answer" type="radio" value="other"><a href="https://example.test/guide">None of the above</a></label>
            <label><input name="answer" type="radio" value="stop" checked>Stop</label>
        </fieldset></form>`);
        expect(form?.questions[0]?.isOther).toBeUndefined();
        expect(form?.encodeAnswers({ q0: { answers: ['None of the above', 'user_note: example custom answer'] } })).toBeNull();
        expect(form?.encodeAnswers({ q0: { answers: ['None of the above (https://example.test/guide)'] } }))
            .toEqual({ answer: 'other' });
    });

    it('recognizes URL labels after URL normalization without repeating their target', () => {
        const form = parseOmpQuestionForm(`<form><p><a href="https://example.test">https://example.test</a></p><input name="answer"></form>`);
        expect(form?.questions[0]?.question).toBe('https://example.test');
    });

    it('projects native labels and preserves option values and hidden fields only for the native response', () => {
        const form = parseOmpQuestionForm(`
            <form>
                <input type="hidden" name="gate" value="native-default">
                <p>Changes apply to this workspace.</p>
                <fieldset>
                    <legend>Which &amp; where?</legend>
                    <input type="radio" name="storage" id="local" value="local-db" checked required>
                    <label for="local">Local</label>
                    <label><input type="radio" name="storage" value="remote-db"> Remote</label>
                </fieldset>
                <div>
                    <label>Notes
                        <textarea name="notes" placeholder="Say more">Remember backups</textarea>
                    </label>
                </div>
            </form>`);

        expect(form?.questions).toEqual([
            {
                id: 'q0', question: 'Which & where?\n\nChanges apply to this workspace.',
                required: true, multiple: false, isOther: true, selected: ['Local'],
                options: [{ label: 'Local' }, { label: 'Remote' }],
            },
            {
                id: 'q1', question: 'Notes', required: false, multiple: false, options: [],
                inputType: 'editor', placeholder: 'Say more', prefill: 'Remember backups',
            },
        ]);
        expect(JSON.stringify(form?.questions)).not.toContain('native-default');
        expect(form?.encodeAnswers({
            q0: { answers: ['Remote'] },
            q1: { answers: ['user_note: Keep\na second copy'] },
        })).toEqual({ gate: 'native-default', storage: 'remote-db', notes: 'Keep\na second copy' });
        expect(form?.encodeAnswers({ q0: { answers: ['None of the above', 'user_note: Another choice'] } }))
            .toEqual({ gate: 'native-default', storage: 'Another choice', notes: '' });
        expect(form?.encodeAnswers({ q0: { answers: ['None of the above'] } })).toBeNull();
        expect(form?.encodeAnswers({ q0: { answers: ['Local', 'Remote'] } })).toBeNull();
        expect(form?.encodeAnswers({ q0: { answers: ['local-db'] } })).toBeNull();
        expect(form?.encodeAnswers({ q0: { answers: ['Local'] }, foreign: { answers: [] } })).toBeNull();
    });

    it('uses the native scalar, array, and default-selection shapes for checkboxes and selects', () => {
        const form = parseOmpQuestionForm(`<form>
            <label><input type="checkbox" name="notify" checked> Notify</label>
            <fieldset>
                <legend>Extras</legend>
                <label><input type="checkbox" name="extras" value="backups"> Backups</label>
                <label><input type="checkbox" name="extras" value="audit" disabled> Audit</label>
            </fieldset>
            <label>Datacenter
                <select name="datacenter"><option value="us">USA</option><option value="eu">Europe</option></select>
            </label>
            <label>Engine
                <select name="engine" required>
                    <option selected disabled value="">Select an engine</option><option value="a">A</option>
                </select>
            </label>
            <select name="versions" multiple aria-label="Versions">
                <option value="19">Version 19</option><option value="20">Version 20</option>
            </select>
        </form>`);

        expect(form?.questions[0]).toMatchObject({ multiple: false, selected: ['Notify'] });
        expect(form?.questions[1]).toMatchObject({ multiple: true, options: [{ label: 'Backups' }] });
        expect(form?.questions[2]).toMatchObject({ multiple: false, selected: ['USA'] });
        expect(form?.questions[3]?.selected).toBeUndefined();
        expect(form?.encodeAnswers({ q3: { answers: ['A'] }, q4: { answers: ['Version 20', 'Version 19'] } }))
            .toEqual({ extras: [], engine: 'a', versions: ['19', '20'] });
        expect(form?.encodeAnswers({
            q0: { answers: ['Notify'] },
            q1: { answers: ['Backups'] },
            q2: { answers: ['Europe'] },
            q3: { answers: ['A'] },
        })).toEqual({ notify: 'on', extras: ['backups'], datacenter: 'eu', engine: 'a', versions: [] });
    });

    it.each(['backups', 'audit', 'native-empty'])('rejects Other values that collide with native choices or hidden sentinels (%s)', (value) => {
        const form = parseOmpQuestionForm(`<form>
            <input type="hidden" name="extras" value="native-empty">
            <fieldset><legend>Extras</legend>
                <label><input type="checkbox" name="extras" value="backups">Backups</label>
                <label><input type="checkbox" name="extras" value="audit" disabled>Audit</label>
            </fieldset>
        </form>`);
        expect(form).not.toBeNull();
        expect(form?.encodeAnswers({ q0: { answers: ['None of the above', 'user_note: ' + value] } })).toBeNull();
        expect(form?.encodeAnswers({ q0: { answers: ['Backups', 'None of the above', 'user_note: ' + value] } })).toBeNull();
        expect(form?.encodeAnswers({ q0: { answers: ['Backups', 'None of the above', 'user_note: custom'] } }))
            .toEqual({ extras: ['backups', 'custom'] });
        expect(form?.encodeAnswers({ q0: { answers: ['Backups'] } })).toEqual({ extras: ['backups'] });
    });

    it('validates required fields and supported text constraints before encoding', () => {
        const form = parseOmpQuestionForm(`<form>
            <input name="count" type="number" min="2" max="4" required>
            <input name="contact" type="email" required>
            <input name="word" minlength="3" maxlength="5" required>
        </form>`);
        const answers = (count: string, contact: string, word: string) => ({
            q0: { answers: ['user_note: ' + count] },
            q1: { answers: ['user_note: ' + contact] },
            q2: { answers: ['user_note: ' + word] },
        });
        expect(form?.encodeAnswers(answers('3', 'test@example.test', 'ready')))
            .toEqual({ count: 3, contact: 'test@example.test', word: 'ready' });
        expect(form?.encodeAnswers(answers('5', 'test@example.test', 'ready'))).toBeNull();
        expect(form?.encodeAnswers(answers('3', 'invalid', 'ready'))).toBeNull();
        expect(form?.encodeAnswers(answers('3', 'test@example.test', '  '))).toBeNull();
        expect(form?.encodeAnswers(answers('3', 'test@example.test', 'longer'))).toBeNull();
    });

    it.each([
        '<script src="https://example.test/"></script><input name="answer">',
        '<input name="answer" onfocus="alert(1)">',
        '<input name="answer" type="password">',
        '<input name="answer" type="file">',
        '<input name="answer" type="text" pattern=".+">',
        '<input name="answer" type="text" autocomplete="current-password">',
        '<label><input name="answer" type="radio">user_note: reserved prefix</label>',
        '<input name="__proto__">',
        '<input name="same"><textarea name="same"></textarea>',
        '<input type="hidden" name="same"><input type="hidden" name="same"><input name="answer">',
        '<img src="https://example.test/image"><input name="answer">',
        '<fieldset disabled><input name="answer"></fieldset>',
        '<a href="javascript:alert(1)">Unsafe</a><input name="answer">',
        '<a href="data:text/html,test">Unsafe</a><input name="answer">',
        '<a href="file:///etc/passwd">Local</a><input name="answer">',
        '<a href="https://user:password@example.test/">Credentials</a><input name="answer">',
        '<a href="//example.test/">Relative</a><input name="answer">',
        '<a href="https://example.test/" onclick="alert(1)">Events</a><input name="answer">',
        '<div href="https://example.test/"><input name="answer"></div>',
    ])('rejects unsupported or unsafe form markup (%s)', (body) => {
        expect(parseOmpQuestionForm(`<form>${body}</form>`)).toBeNull();
    });
});
