import { describe, it, expect, vi, afterEach } from 'vitest';
import Handlebars from 'handlebars';
import { HandlebarsAdapter } from './handlebars-adapter';

describe('HandlebarsAdapter', () => {
  const adapter = new HandlebarsAdapter();

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('extractVariables', () => {
    it('extracts variable names from standard Handlebars template', () => {
      const template = '{{Date}}-{{Direction}}-{{Contact}}-{{Description}}';
      const variables = adapter.extractVariables(template);
      expect(variables).toEqual(['Date', 'Direction', 'Contact', 'Description']);
    });

    it('extracts variables and de-duplicates them', () => {
      const template = '{{Date}}-{{Date}}-{{Contact}}';
      const variables = adapter.extractVariables(template);
      expect(variables).toEqual(['Date', 'Contact']);
    });

    it('extracts variables from triple-stash unescaped expressions', () => {
      const template = '{{{RawField}}}-{{NormalField}}';
      const variables = adapter.extractVariables(template);
      expect(variables).toEqual(['RawField', 'NormalField']);
    });

    it('returns empty array when template has no variables', () => {
      expect(adapter.extractVariables('static-string-without-vars')).toEqual([]);
      expect(adapter.extractVariables('')).toEqual([]);
    });

    it('returns empty array when template syntax is malformed', () => {
      expect(adapter.extractVariables('{{unclosed')).toEqual([]);
    });

    it('returns a frozen readonly array and reuses cached extraction on repeated calls', () => {
      const localAdapter = new HandlebarsAdapter();
      const parseSpy = vi.spyOn(Handlebars, 'parse');

      const first = localAdapter.extractVariables('{{Alpha}}-{{Beta}}');
      const second = localAdapter.extractVariables('{{Alpha}}-{{Beta}}');

      expect(parseSpy).toHaveBeenCalledTimes(1);
      expect(second).toBe(first);
      expect(Object.isFrozen(first)).toBe(true);
      expect(() => {
        (first as string[]).push('Gamma');
      }).toThrow(TypeError);
    });

    it('evicts least-recently-used entries in O(1) order when maxCacheSize is exceeded', () => {
      const lruAdapter = new HandlebarsAdapter({ maxCacheSize: 2 });
      const parseSpy = vi.spyOn(Handlebars, 'parse');

      lruAdapter.extractVariables('{{A}}'); // miss (1): [A]
      lruAdapter.extractVariables('{{B}}'); // miss (2): [A, B]
      lruAdapter.extractVariables('{{A}}'); // hit  (2): [B, A]
      lruAdapter.extractVariables('{{C}}'); // miss (3): evicts B -> [A, C]

      expect(parseSpy).toHaveBeenCalledTimes(3);

      // A was refreshed, so it must still be cached
      lruAdapter.extractVariables('{{A}}');
      expect(parseSpy).toHaveBeenCalledTimes(3);

      // B was evicted, so it must re-parse
      lruAdapter.extractVariables('{{B}}');
      expect(parseSpy).toHaveBeenCalledTimes(4);
    });
  });

  describe('validate', () => {
    it('returns true when all variables are present in allowedVariables list', () => {
      const template = '{{Date}}-{{Direction}}-{{Contact}}-{{Description}}';
      const allowed = ['Date', 'Direction', 'Contact', 'Description', 'ExtraField'];
      expect(adapter.validate(template, allowed)).toBe(true);
    });

    it('returns false when at least one variable is missing from allowedVariables list', () => {
      const template = '{{Date}}-{{DoesNotExist}}';
      const allowed = ['Date', 'Direction', 'Contact'];
      expect(adapter.validate(template, allowed)).toBe(false);
    });

    it('returns true for templates without any variables against empty allowed list', () => {
      expect(adapter.validate('static-text', [])).toBe(true);
      expect(adapter.validate('', [])).toBe(true);
    });

    it('returns false when template syntax is invalid', () => {
      expect(adapter.validate('{{bad syntax', ['bad'])).toBe(false);
    });

    it('returns false for templates containing BlockStatements (e.g. {{#if}}) per ADR 0003', () => {
      const template = '{{#if Date}}{{Date}}{{/if}}';
      expect(adapter.validate(template, ['Date'])).toBe(false);
    });

    it('returns false for templates containing {{#each}} loops per ADR 0003', () => {
      const template = '{{#each Items}}{{this}}{{/each}}';
      expect(adapter.validate(template, ['Items'])).toBe(false);
    });

    it('returns false for templates containing helper calls with parameters per ADR 0003', () => {
      const template = '{{uppercase Title}}';
      expect(adapter.validate(template, ['Title', 'uppercase'])).toBe(false);
    });

    it('natively supports namespace/root wildcarding with wildcard patterns (e.g. Context.*)', () => {
      const template = '{{Context.generatedFolderId}}-{{Context.stepResults.destinationPath}}-{{Context}}';
      expect(adapter.validate(template, ['Context.*'])).toBe(true);
    });

    it('supports arbitrary namespace wildcard patterns (e.g. DynamicData.*)', () => {
      const template = '{{DynamicData.user.id}}-{{DynamicData.meta}}';
      expect(adapter.validate(template, ['DynamicData.*'])).toBe(true);
    });

    it('supports global wildcard pattern (*)', () => {
      const template = '{{Anything.goes}}-{{RandomVar}}';
      expect(adapter.validate(template, ['*'])).toBe(true);
    });

    it('rejects variables when wildcard pattern does not match prefix boundary', () => {
      const template = '{{Contextual}}';
      expect(adapter.validate(template, ['Context.*'])).toBe(false);
    });

    it('rejects Context.* variables when Context.* is not in allowedVariables', () => {
      const template = '{{Context.generatedFolderId}}';
      expect(adapter.validate(template, ['Date', 'Direction'])).toBe(false);
    });

    it('does not wildcard other namespaces that are not authorized', () => {
      const template = '{{OtherNamespace.foo}}';
      expect(adapter.validate(template, ['Context.*'])).toBe(false);
    });

    it('reuses cached AST analysis across validate and extractVariables calls', () => {
      const localAdapter = new HandlebarsAdapter();
      const parseSpy = vi.spyOn(Handlebars, 'parse');

      expect(localAdapter.validate('{{Date}}-{{Contact}}', ['Date', 'Contact'])).toBe(true);
      expect(localAdapter.validate('{{Date}}-{{Contact}}', ['Date'])).toBe(false);
      expect(localAdapter.extractVariables('{{Date}}-{{Contact}}')).toEqual(['Date', 'Contact']);

      expect(parseSpy).toHaveBeenCalledTimes(1);
    });
  });

  describe('evaluate', () => {
    it('interpolates payload variables into the template', () => {
      const template = '{{Date}}-{{Direction}}-{{Contact}}-{{Description}}';
      const context = {
        Date: '260825',
        Direction: 'IN',
        Contact: 'Jane Doe',
        Description: 'Project kick-off',
      };
      const result = adapter.evaluate(template, context);
      expect(result).toBe('260825-IN-Jane Doe-Project kick-off');
    });

    it('preserves special characters without HTML entity escaping (ADR 0003: noEscape)', () => {
      const template = '{{Description}}';
      const context = {
        Description: 'Smith & Jones <architects> "quotes" \'single\'',
      };
      const result = adapter.evaluate(template, context);
      expect(result).toBe('Smith & Jones <architects> "quotes" \'single\'');
    });

    it('renders missing context variables as empty strings without throwing', () => {
      const template = '{{Date}}-{{MissingField}}-{{Contact}}';
      const context = {
        Date: '260825',
        Contact: 'Jane Doe',
      };
      const result = adapter.evaluate(template, context);
      expect(result).toBe('260825--Jane Doe');
    });

    it('caches compiled template delegates across repeated evaluate calls', () => {
      const localAdapter = new HandlebarsAdapter();
      const compileSpy = vi.spyOn(Handlebars, 'compile');

      expect(localAdapter.evaluate('{{Name}}-{{Role}}', { Name: 'Alice', Role: 'Lead' })).toBe(
        'Alice-Lead'
      );
      expect(localAdapter.evaluate('{{Name}}-{{Role}}', { Name: 'Bob', Role: 'PM' })).toBe(
        'Bob-PM'
      );

      expect(compileSpy).toHaveBeenCalledTimes(1);
    });

    it('evicts least-recently-used compiled delegates when maxCacheSize is exceeded', () => {
      const lruAdapter = new HandlebarsAdapter({ maxCacheSize: 2 });
      const compileSpy = vi.spyOn(Handlebars, 'compile');

      expect(lruAdapter.evaluate('{{A}}', { A: '1' })).toBe('1'); // miss (1): [A]
      expect(lruAdapter.evaluate('{{B}}', { B: '2' })).toBe('2'); // miss (2): [A, B]
      expect(lruAdapter.evaluate('{{A}}', { A: '3' })).toBe('3'); // hit  (2): [B, A]
      expect(lruAdapter.evaluate('{{C}}', { C: '4' })).toBe('4'); // miss (3): evicts B -> [A, C]

      expect(compileSpy).toHaveBeenCalledTimes(3);

      // A was refreshed, so it must still be cached
      expect(lruAdapter.evaluate('{{A}}', { A: '5' })).toBe('5');
      expect(compileSpy).toHaveBeenCalledTimes(3);

      // B was evicted, so it must re-compile
      expect(lruAdapter.evaluate('{{B}}', { B: '6' })).toBe('6');
      expect(compileSpy).toHaveBeenCalledTimes(4);
    });
  });

  describe('parseMustacheTemplate', () => {
    it('parses domain-agnostic mustache tokens and literal segments without imposing field rules', () => {
      expect(adapter.parseMustacheTemplate('{{action.name}}')).toEqual({
        tokens: [{ original: 'action.name', parts: ['action', 'name'] }],
        literals: ['', ''],
      });

      expect(adapter.parseMustacheTemplate('{{date}}')).toEqual({
        tokens: [{ original: 'date', parts: ['date'] }],
        literals: ['', ''],
      });

      expect(adapter.parseMustacheTemplate('{{section}}-{{number}}-{{revision}}')).toEqual({
        tokens: [
          { original: 'section', parts: ['section'] },
          { original: 'number', parts: ['number'] },
          { original: 'revision', parts: ['revision'] },
        ],
        literals: ['', '-', '-', ''],
      });

      expect(adapter.parseMustacheTemplate('SUB-{{specTag.key}}-{{revision}}!')).toEqual({
        tokens: [
          { original: 'specTag.key', parts: ['specTag', 'key'] },
          { original: 'revision', parts: ['revision'] },
        ],
        literals: ['SUB-', '-', '!'],
      });

      expect(adapter.parseMustacheTemplate('{{a.b.c}}')).toEqual({
        tokens: [{ original: 'a.b.c', parts: ['a', 'b', 'c'] }],
        literals: ['', ''],
      });

      expect(adapter.parseMustacheTemplate('{{calculated.fileName}}')).toEqual({
        tokens: [{ original: 'calculated.fileName', parts: ['calculated', 'fileName'] }],
        literals: ['', ''],
      });

      expect(adapter.parseMustacheTemplate('{{Document.data.section}}')).toEqual({
        tokens: [{ original: 'Document.data.section', parts: ['Document', 'data', 'section'] }],
        literals: ['', ''],
      });

      expect(adapter.parseMustacheTemplate('static text only')).toEqual({
        tokens: [],
        literals: ['static text only'],
      });

      expect(adapter.parseMustacheTemplate('')).toEqual({
        tokens: [],
        literals: [''],
      });
    });

    it.each([
      ['malformed syntax', '{{unclosed'],
      ['BlockStatement #if', '{{#if action}}{{action.name}}{{/if}}'],
      ['BlockStatement #each', '{{#each items}}{{name}}{{/each}}'],
      ['helper parameters', '{{upper section}}'],
      ['hash arguments', '{{section foo="bar"}}'],
      ['SubExpression', '{{(helper section)}}'],
      ['triple-stache unescaped', '{{{action.name}}}'],
      ['comment statement', '{{! comment }}{{action.name}}'],
      ['partial statement', '{{> myPartial}}'],
      ['@root data variable', '{{@root.section}}'],
      ['@index data variable', '{{@index}}'],
      ['parent depth traversal', '{{../section}}'],
      ['parent .. bare reference', '{{..}}'],
      ['this bare reference', '{{this}}'],
      ['this.property reference', '{{this.section}}'],
      ['this/property relative path', '{{this/section}}'],
      ['this/a/b nested relative path', '{{this/a/b}}'],
      ['dot bare reference', '{{.}}'],
      ['./property reference', '{{./section}}'],
    ])('rejects %s: %s', (_label, template) => {
      expect(() => adapter.parseMustacheTemplate(template)).toThrow();
    });

    it('returns a deeply frozen result and reuses cached parsed templates on repeated calls', () => {
      const localAdapter = new HandlebarsAdapter();
      const parseSpy = vi.spyOn(Handlebars, 'parse');

      const first = localAdapter.parseMustacheTemplate('SUB-{{specTag.key}}-{{revision}}');
      const second = localAdapter.parseMustacheTemplate('SUB-{{specTag.key}}-{{revision}}');

      expect(parseSpy).toHaveBeenCalledTimes(1);
      expect(second).toBe(first);
      expect(Object.isFrozen(first)).toBe(true);
      expect(Object.isFrozen(first.tokens)).toBe(true);
      expect(Object.isFrozen(first.literals)).toBe(true);
      expect(Object.isFrozen(first.tokens[0])).toBe(true);
      expect(Object.isFrozen(first.tokens[0].parts)).toBe(true);
      expect(() => {
        (first.literals as string[]).push('mutated');
      }).toThrow(TypeError);
      expect(() => {
        (first.tokens[0].parts as string[]).push('mutated');
      }).toThrow(TypeError);
    });

    it('evicts least-recently-used parsed mustache templates when maxCacheSize is exceeded', () => {
      const lruAdapter = new HandlebarsAdapter({ maxCacheSize: 2 });
      const parseSpy = vi.spyOn(Handlebars, 'parse');

      lruAdapter.parseMustacheTemplate('{{a}}'); // miss (1): [a]
      lruAdapter.parseMustacheTemplate('{{b}}'); // miss (2): [a, b]
      lruAdapter.parseMustacheTemplate('{{a}}'); // hit  (2): [b, a]
      lruAdapter.parseMustacheTemplate('{{c}}'); // miss (3): evicts b -> [a, c]

      expect(parseSpy).toHaveBeenCalledTimes(3);

      // a was refreshed, so it must still be cached
      lruAdapter.parseMustacheTemplate('{{a}}');
      expect(parseSpy).toHaveBeenCalledTimes(3);

      // b was evicted, so it must re-parse
      lruAdapter.parseMustacheTemplate('{{b}}');
      expect(parseSpy).toHaveBeenCalledTimes(4);
    });
  });
});
