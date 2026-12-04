const fs = require('node:fs/promises');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const prodUrl = 'https://vrbbhmwwelfpgvvffsap.supabase.co';

async function build(output, url, key, local = false) {
  if (!output) throw new Error('Укажите новую папку для сборки.');
  if (local ? Boolean(url || key) : (!/^https:\/\/[a-z0-9]+\.supabase\.co$/.test(url || '') ||
    url === prodUrl || !/^sb_publishable_[A-Za-z0-9_-]+$/.test(key || ''))) {
    throw new Error('Укажите адрес отдельного Supabase и его Publishable key, либо явно выберите --local.');
  }
  const target = path.resolve(output);
  const html = await fs.readFile(path.join(root, 'index.html'), 'utf8');
  const manifest = JSON.parse(await fs.readFile(path.join(root, 'manifest.webmanifest'), 'utf8'));
  const assets = [...new Set(['index.html', 'service-worker.js', 'vendor/SUPABASE-LICENSE.txt',
    ...Array.from(html.matchAll(/(?:src|href)="\.\/([a-z0-9_./-]+)"/gi), match => match[1]),
    ...manifest.icons.map(icon => icon.src.replace(/^\.\//, ''))])].filter(file => file !== 'config.js');
  const files = await Promise.all(assets.map(async file => {
    if (!/^[\w./-]+$/.test(file) || path.isAbsolute(file) ||
        file.split('/').some(part => part === '..' || part === '.')) throw new Error('Неверный путь к ресурсу.');
    return [file, await fs.readFile(path.join(root, file))];
  }));
  await fs.mkdir(target); // fail rather than mixing releases or overwriting anything
  for (const [file, bytes] of files) {
    const dest = path.join(target, file);
    await fs.mkdir(path.dirname(dest), {recursive: true});
    await fs.writeFile(dest, bytes, {flag: 'wx'});
  }
  await fs.writeFile(path.join(target, 'config.js'), 'window.CRM_CONFIG = Object.freeze(' +
    JSON.stringify({supabaseUrl: url || '', supabasePublishableKey: key || ''}, null, 2) + ');\n', {flag: 'wx'});
}

if (require.main === module) {
  const [output, mode, ...other] = process.argv.slice(2);
  if (other.length || (mode !== undefined && mode !== '--local')) {
    console.error('Использование: node scripts/build-release.cjs <новая папка> [--local]');
    process.exitCode = 1;
  } else {
    build(output, process.env.CRM_SUPABASE_URL, process.env.CRM_SUPABASE_PUBLISHABLE_KEY, mode === '--local')
      .then(() => console.log('Сборка готова:', path.resolve(output)))
      .catch(error => { console.error(error.message); process.exitCode = 1; });
  }
}
module.exports = {build};
