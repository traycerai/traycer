import {
  Hooks,
  Lexer,
  Marked,
  Parser,
  Renderer,
  TextRenderer,
  Tokenizer,
  getDefaults,
  marked,
  type MarkedExtension,
  type MarkedOptions,
  type Token,
  type TokensList,
} from "marked";

/**
 * The shape `@tiptap/markdown` accepts for its `marked` option: the module
 * object (`typeof marked`), not a `Marked` instance.
 */
export type MarkedModule = typeof marked;

/**
 * A `marked` module object backed by its own private `Marked` instance.
 *
 * Tiptap creates a private instance by default but copies the module's
 * registrations into it. Start with a clean lexer so that another renderer
 * cannot change how a page or message is read. Each registration captures
 * the editor, so the lifetime of the instance must match that of the editor.
 *
 * WHY AN ADAPTER RATHER THAN `new Marked()`. The option is typed
 * `typeof marked` - a callable with the module's statics - and a `Marked`
 * instance is neither callable nor structurally assignable (it carries private
 * members). The manager itself only touches `use`, `defaults`, `Lexer` and
 * `setOptions`; the rest is filled in so the object is a complete, honest
 * module stand-in rather than a partial one hidden behind a cast. `defaults`
 * is re-read after every `use` / `setOptions` exactly as the real module does
 * (`Marked.use()` replaces `this.defaults` rather than mutating it), because
 * the manager constructs lexers with `new Lexer(markedInstance.defaults)`.
 *
 * One `marked` copy must resolve for both this package and `@tiptap/markdown`
 * (the catalog pins the same major Tiptap depends on) - with two copies the
 * classes come from separate declarations and this object would not type
 * against Tiptap's option.
 */
export function createIsolatedMarked(): MarkedModule {
  const instance = new Marked();

  function parse(
    src: string,
    options: MarkedOptions & { async: true },
  ): Promise<string>;
  function parse(
    src: string,
    options: MarkedOptions & { async: false },
  ): string;
  function parse(
    src: string,
    options: MarkedOptions | null | undefined,
  ): string | Promise<string>;
  function parse(
    src: string,
    options: MarkedOptions | null | undefined,
  ): string | Promise<string> {
    return instance.parse(src, options);
  }

  const setOptions = (options: MarkedOptions): MarkedModule => {
    instance.setOptions(options);
    isolated.defaults = instance.defaults;
    return isolated;
  };

  const use = (...extensions: MarkedExtension[]): MarkedModule => {
    instance.use(...extensions);
    isolated.defaults = instance.defaults;
    return isolated;
  };

  const isolated: MarkedModule = Object.assign(parse, {
    options: setOptions,
    setOptions,
    getDefaults,
    defaults: instance.defaults,
    use,
    walkTokens: instance.walkTokens.bind(instance),
    parseInline: instance.parseInline,
    Parser,
    // The real module exposes the statics `Parser.parse` / `Lexer.lex` here
    // (callers pass options explicitly); mirrored with the same generic
    // signatures rather than routed through the private instance.
    parser: <ParserOutput = string, RendererOutput = string>(
      tokens: Token[],
      options: MarkedOptions<ParserOutput, RendererOutput> | undefined,
    ): ParserOutput =>
      Parser.parse<ParserOutput, RendererOutput>(tokens, options),
    Renderer,
    TextRenderer,
    Lexer,
    lexer: <ParserOutput = string, RendererOutput = string>(
      src: string,
      options: MarkedOptions<ParserOutput, RendererOutput> | undefined,
    ): TokensList => Lexer.lex<ParserOutput, RendererOutput>(src, options),
    Tokenizer,
    Hooks,
    // `marked.parse` IS the module object (`marked.parse = marked`), so the
    // member is self-referential and cannot be named inside its own
    // initializer; the real module is a type-correct placeholder that the
    // next statement replaces before anything can observe it.
    parse: marked,
  });
  isolated.parse = isolated;
  return isolated;
}
