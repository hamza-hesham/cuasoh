#!/usr/bin/env node
import { createTerminal, terminalDraw, createSize, createRect, createParagraph, renderParagraph, blockBordered, createTitle, frameRenderWidget } from 'terminui';
import { createBackend } from './src/backend.js';
import { stdin as input, stdout as output } from 'node:process';

const backend = createBackend();
const terminal = createTerminal(backend);

output.write('\x1b[?1049h');
output.write('\x1b[2J\x1b[H');

terminalDraw(terminal, (frame) => {
  const p = createParagraph('Hello from terminui!', {
    block: blockBordered({ titles: [createTitle('Test')] }),
  });
  frameRenderWidget(frame, renderParagraph(p), frame.area);
});

console.error('Rendered. Press any key to exit...');

input.setRawMode(true);
input.resume();
input.on('data', () => {
  output.write('\x1b[?1049l');
  output.write('\x1b[?25h');
  process.exit(0);
});
