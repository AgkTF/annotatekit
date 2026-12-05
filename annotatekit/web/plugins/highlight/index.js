/* annotatekit plugin: syntax colors for code blocks. It loads the vendored highlight.js core and a
   small set of languages. The file-viewer plugin uses the same highlighter. */
import hljs from '../../vendor/highlight/core.min.js';
import bash from '../../vendor/highlight/languages/bash.min.js';
import csharp from '../../vendor/highlight/languages/csharp.min.js';
import css from '../../vendor/highlight/languages/css.min.js';
import diff from '../../vendor/highlight/languages/diff.min.js';
import ini from '../../vendor/highlight/languages/ini.min.js';
import javascript from '../../vendor/highlight/languages/javascript.min.js';
import json from '../../vendor/highlight/languages/json.min.js';
import markdown from '../../vendor/highlight/languages/markdown.min.js';
import plaintext from '../../vendor/highlight/languages/plaintext.min.js';
import python from '../../vendor/highlight/languages/python.min.js';
import shell from '../../vendor/highlight/languages/shell.min.js';
import sql from '../../vendor/highlight/languages/sql.min.js';
import typescript from '../../vendor/highlight/languages/typescript.min.js';
import xml from '../../vendor/highlight/languages/xml.min.js';
import yaml from '../../vendor/highlight/languages/yaml.min.js';

const languages = {
  bash, csharp, css, diff, ini, javascript, json, markdown, plaintext, python, shell, sql,
  typescript, xml, yaml,
};
for (const [name, language] of Object.entries(languages)) hljs.registerLanguage(name, language);
hljs.registerAliases(['text', 'txt'], { languageName: 'plaintext' });
hljs.registerAliases(['toml'], { languageName: 'ini' });
hljs.configure({ ignoreUnescapedHTML: true });

export { hljs };

export default {
  // Color the code of one block, when highlight.js has its language and it is not plain text.
  code(code, language) {
    if (!hljs.getLanguage(language) || hljs.getLanguage(language) === hljs.getLanguage('plaintext')) return;
    code.innerHTML = hljs.highlight(code.textContent, { language, ignoreIllegals: true }).value;
    code.classList.add('hljs');
  },
};
