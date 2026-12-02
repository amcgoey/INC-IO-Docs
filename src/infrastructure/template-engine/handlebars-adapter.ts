import Handlebars from 'handlebars';
import { deepFreeze, type DeepReadonly } from '../validation/json-schema';

const DEFAULT_MAX_CACHE_SIZE = 1000;

export interface HandlebarsAdapterOptions {
  maxCacheSize?: number | undefined;
}

class LruCache<K, V> {
  private readonly map = new Map<K, V>();
  private readonly maxSize: number;

  constructor(maxSize: number) {
    if (!Number.isFinite(maxSize) || maxSize < 0) {
      throw new RangeError(`maxCacheSize must be a non-negative finite number, got ${maxSize}`);
    }
    this.maxSize = Math.floor(maxSize);
  }

  public get(key: K): V | undefined {
    const value = this.map.get(key);
    if (value !== undefined) {
      this.map.delete(key);
      this.map.set(key, value);
    }
    return value;
  }

  public set(key: K, value: V): void {
    if (this.maxSize === 0) {
      return;
    }
    if (this.map.has(key)) {
      this.map.delete(key);
    } else if (this.map.size >= this.maxSize) {
      const oldestKey = this.map.keys().next().value;
      if (oldestKey !== undefined) {
        this.map.delete(oldestKey);
      }
    }
    this.map.set(key, value);
  }
}

interface HandlebarsPathNode {
  type?: string;
  original?: string;
  parts?: string[];
  data?: boolean;
  depth?: number;
}

interface HandlebarsAstNode {
  type?: string;
  original?: string;
  value?: string;
  escaped?: boolean;
  path?: HandlebarsPathNode;
  body?: unknown[];
  program?: unknown;
  inverse?: unknown;
  params?: unknown[];
  hash?: { pairs?: unknown[] };
}

interface MustacheTemplateToken {
  original: string;
  parts: string[];
}

interface ParsedMustacheTemplate {
  tokens: MustacheTemplateToken[];
  literals: string[];
}

interface CachedAstInfo {
  readonly validSyntax: boolean;
  readonly containsLogic: boolean;
  readonly variables: readonly string[];
}

export class HandlebarsAdapter {
  private readonly astCache: LruCache<string, DeepReadonly<CachedAstInfo>>;
  private readonly compiledTemplateCache: LruCache<string, Handlebars.TemplateDelegate>;
  private readonly parsedMustacheCache: LruCache<string, DeepReadonly<ParsedMustacheTemplate>>;

  constructor(options: HandlebarsAdapterOptions = {}) {
    const maxCacheSize = options.maxCacheSize ?? DEFAULT_MAX_CACHE_SIZE;
    this.astCache = new LruCache<string, DeepReadonly<CachedAstInfo>>(maxCacheSize);
    this.compiledTemplateCache = new LruCache<string, Handlebars.TemplateDelegate>(maxCacheSize);
    this.parsedMustacheCache = new LruCache<string, DeepReadonly<ParsedMustacheTemplate>>(
      maxCacheSize
    );
  }
  /**
   * Traverses the Handlebars AST recursively and executes the visitor on each node.
   */
  private walkAst(node: unknown, visitor: (node: HandlebarsAstNode) => boolean | void): void {
    if (!node || typeof node !== 'object') {
      return;
    }

    const astNode = node as HandlebarsAstNode;
    const shouldStop = visitor(astNode);
    if (shouldStop === false) {
      return;
    }

    if (Array.isArray(astNode.body)) {
      for (const child of astNode.body) {
        this.walkAst(child, visitor);
      }
    }

    if (astNode.program) {
      this.walkAst(astNode.program, visitor);
    }

    if (astNode.inverse) {
      this.walkAst(astNode.inverse, visitor);
    }
  }

  private analyzeTemplate(template: string): DeepReadonly<CachedAstInfo> {
    const cached = this.astCache.get(template);
    if (cached !== undefined) {
      return cached;
    }

    let info: DeepReadonly<CachedAstInfo>;
    try {
      const ast = Handlebars.parse(template);
      const variables: string[] = [];
      let containsLogic = false;

      this.walkAst(ast, (astNode) => {
        if (
          !containsLogic &&
          (astNode.type === 'BlockStatement' ||
            astNode.type === 'SubExpression' ||
            (astNode.type === 'MustacheStatement' && Array.isArray(astNode.params) && astNode.params.length > 0))
        ) {
          containsLogic = true;
        }

        if (
          astNode.type === 'MustacheStatement' &&
          astNode.path?.type === 'PathExpression' &&
          astNode.path.original &&
          (!astNode.params || astNode.params.length === 0)
        ) {
          variables.push(astNode.path.original);
        }
      });

      info = deepFreeze({
        validSyntax: true,
        containsLogic,
        variables: [...new Set(variables)],
      });
    } catch {
      info = deepFreeze({
        validSyntax: false,
        containsLogic: false,
        variables: [],
      });
    }

    this.astCache.set(template, info);
    return info;
  }

  /**
   * Extracts all variable names referenced in pure Handlebars mustache statements.
   */
  public extractVariables(template: string): readonly string[] {
    return this.analyzeTemplate(template).variables;
  }

  /**
   * Validates that the template parses successfully, strictly contains no logic blocks
   * or helper calls (ADR 0003), and all referenced variables exist within the allowed variables list.
   */
  public validate(template: string, allowedVariables: readonly string[]): boolean {
    const info = this.analyzeTemplate(template);
    if (!info.validSyntax || info.containsLogic) {
      return false;
    }

    const referencedVariables = info.variables;
    const allowedSet = new Set(allowedVariables);
    const hasCatchAll = allowedSet.has('*');
    const wildcardPrefixes = allowedVariables
      .filter((pattern) => pattern.endsWith('.*') || (pattern.endsWith('*') && pattern !== '*'))
      .map((pattern) => (pattern.endsWith('.*') ? pattern.slice(0, -2) : pattern.slice(0, -1)));

    return referencedVariables.every((variable) => {
      if (hasCatchAll || allowedSet.has(variable)) {
        return true;
      }
      for (const prefix of wildcardPrefixes) {
        if (variable === prefix || variable.startsWith(`${prefix}.`)) {
          return true;
        }
      }
      return false;
    });
  }

  /**
   * Evaluates the template against the provided context using noEscape to preserve raw strings.
   */
  public evaluate(template: string, context: { [key: string]: unknown }): string {
    let compiled = this.compiledTemplateCache.get(template);
    if (compiled === undefined) {
      compiled = Handlebars.compile(template, { noEscape: true });
      this.compiledTemplateCache.set(template, compiled);
    }
    return compiled(context);
  }

  /**
   * Parses a logic-less Handlebars mustache template into ordered path-expression tokens and
   * literal segments, rejecting logic blocks, helpers, comments, partials, unescaped mustaches,
   * data variables, and relative/parent context paths.
   */
  public parseMustacheTemplate(template: string): DeepReadonly<ParsedMustacheTemplate> {
    const cached = this.parsedMustacheCache.get(template);
    if (cached !== undefined) {
      return cached;
    }

    const ast = Handlebars.parse(template) as unknown as HandlebarsAstNode;
    const body = Array.isArray(ast.body) ? ast.body : [];

    const tokens: MustacheTemplateToken[] = [];
    const literals: string[] = [];
    let currentLiteral = '';

    for (const rawStatement of body) {
      const stmt = rawStatement as HandlebarsAstNode;
      if (stmt.type === 'ContentStatement') {
        currentLiteral += typeof stmt.value === 'string' ? stmt.value : (stmt.original ?? '');
        continue;
      }

      if (stmt.type !== 'MustacheStatement') {
        throw new Error(`Unsupported Handlebars statement "${stmt.type ?? 'unknown'}" in template`);
      }

      if (stmt.escaped === false) {
        throw new Error('Triple-stash unescaped expressions ({{{...}}}) are not allowed in templates');
      }

      if (Array.isArray(stmt.params) && stmt.params.length > 0) {
        throw new Error('Helper parameters are not allowed in templates');
      }

      if (stmt.hash && Array.isArray(stmt.hash.pairs) && stmt.hash.pairs.length > 0) {
        throw new Error('Hash arguments are not allowed in templates');
      }

      const pathNode = stmt.path;
      if (!pathNode || pathNode.type !== 'PathExpression') {
        throw new Error('SubExpressions and literal mustaches are not allowed in templates');
      }

      if (pathNode.data === true) {
        throw new Error(`Data variables ("${pathNode.original ?? '@'}") are not allowed in templates`);
      }

      if (typeof pathNode.depth === 'number' && pathNode.depth > 0) {
        throw new Error(`Parent path traversal ("${pathNode.original ?? '../'}") is not allowed in templates`);
      }

      const original = pathNode.original ?? '';
      if (
        original === 'this' ||
        original.startsWith('this.') ||
        original.startsWith('this/') ||
        original === '.' ||
        original.startsWith('./') ||
        original.startsWith('..')
      ) {
        throw new Error(`Relative context path "${original}" is not allowed in templates`);
      }

      const parts = Array.isArray(pathNode.parts) ? pathNode.parts : [];
      if (parts.length === 0 || parts.some((part) => part.trim().length === 0)) {
        throw new Error(`Invalid path "${original}" in template`);
      }

      literals.push(currentLiteral);
      currentLiteral = '';
      tokens.push({ original, parts });
    }

    literals.push(currentLiteral);
    const parsed = deepFreeze({ tokens, literals });
    this.parsedMustacheCache.set(template, parsed);
    return parsed;
  }
}
