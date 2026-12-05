// Syntax highlighting for the review page. It loads the vendored highlight.js core and a small set
// of languages, and puts the highlighter on window.hljs. page.js runs after this module (both are
// deferred) and uses the highlighter when it exists.
import hljs from './highlight/core.min.js';
import bash from './highlight/languages/bash.min.js';
import csharp from './highlight/languages/csharp.min.js';
import css from './highlight/languages/css.min.js';
import diff from './highlight/languages/diff.min.js';
import ini from './highlight/languages/ini.min.js';
import javascript from './highlight/languages/javascript.min.js';
import json from './highlight/languages/json.min.js';
import markdown from './highlight/languages/markdown.min.js';
import plaintext from './highlight/languages/plaintext.min.js';
import python from './highlight/languages/python.min.js';
import shell from './highlight/languages/shell.min.js';
import sql from './highlight/languages/sql.min.js';
import typescript from './highlight/languages/typescript.min.js';
import xml from './highlight/languages/xml.min.js';
import yaml from './highlight/languages/yaml.min.js';

const languages = {
  bash, csharp, css, diff, ini, javascript, json, markdown, plaintext, python, shell, sql,
  typescript, xml, yaml,
};
for (const [name, language] of Object.entries(languages)) hljs.registerLanguage(name, language);
hljs.registerAliases(['text', 'txt'], { languageName: 'plaintext' });
hljs.registerAliases(['toml'], { languageName: 'ini' });
hljs.configure({ ignoreUnescapedHTML: true });
window.hljs = hljs;
