const fs = require('node:fs');
const text = fs.readFileSync(0, 'utf8').trim();
if (text) {
  const values = text.split(/\s+/).map(Number);
  console.log(values.slice(1, 1 + values[0]).reduce((a, b) => a + b, 0));
}
