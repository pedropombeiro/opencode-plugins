// The host entry: the window half of the desktop part. The logic lives in
// setup.js so tests load it as a real module.
const plugin = require('@opencode/plugin');
const { setup } = require('./setup.js');

module.exports = plugin.defineWindow(setup);
