const fs = require('node:fs');
const path = require('node:path');

const rootDirectory = path.resolve(__dirname, '..');
const outputDirectory = path.join(rootDirectory, 'dist');

fs.mkdirSync(path.join(outputDirectory, 'frontend'), { recursive: true });
fs.mkdirSync(path.join(outputDirectory, 'assets'), { recursive: true });
fs.copyFileSync(
  path.join(rootDirectory, 'index.html'),
  path.join(outputDirectory, 'index.html')
);
fs.copyFileSync(
  path.join(rootDirectory, 'frontend', 'home.js'),
  path.join(outputDirectory, 'frontend', 'home.js')
);
fs.copyFileSync(
  path.join(rootDirectory, 'frontend', 'manifest.webmanifest'),
  path.join(outputDirectory, 'manifest.webmanifest')
);
fs.copyFileSync(
  path.join(rootDirectory, 'frontend', 'service-worker.js'),
  path.join(outputDirectory, 'service-worker.js')
);
fs.cpSync(
  path.join(rootDirectory, 'assets'),
  path.join(outputDirectory, 'assets'),
  { recursive: true }
);
fs.writeFileSync(
  path.join(outputDirectory, '_redirects'),
  '/api/* https://community-hall-booking-api-oenc.onrender.com/api/:splat 200!\n'
);
fs.writeFileSync(
  path.join(outputDirectory, '_headers'),
  [
    '/manifest.webmanifest',
    '  Content-Type: application/manifest+json',
    '  Cache-Control: no-cache',
    '/service-worker.js',
    '  Cache-Control: no-cache',
    '/frontend/home.js',
    '  Cache-Control: no-cache',
    '/index.html',
    '  Cache-Control: no-cache',
    '/',
    '  Cache-Control: no-cache'
  ].join('\n') + '\n'
);

console.log('Netlify static site built in dist/.');
