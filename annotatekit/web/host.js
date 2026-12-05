/* annotatekit: the default host file. A host serves its own host.js from its assets folder, with
   the same default export: its plugins, layout hooks, submit buttons, and text. The page API is
   in README.md. This default has no plugin, no layout hook, and one Send button. */
export default {
  plugins: [],
  layout: {},
  actions: [{ id: 'send', label: 'Send', fields: {}, enabled: (state) => state.count > 0 }],
  text: {},
};
