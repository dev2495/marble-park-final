#!/usr/bin/env node
/**
 * Checks that the help fits the app: every staff page has its own help behind the ?,
 * and every guide screen, written topic, page and picture that the help names is there.
 *
 *   node scripts/check-help.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const web = path.join(root, 'apps/web');
const source = fs.readFileSync(path.join(web, 'src/lib/help-content.ts'), 'utf8');
const { outputText } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } });
const { HELP_TOPICS, CHANGES, PAGE_HELP } = await import(`data:text/javascript;base64,${Buffer.from(outputText).toString('base64')}`);

const problems = [];
const check = (good, text) => { if (!good) problems.push(text); };

const pages = [];
const walk = (folder) => {
  for (const entry of fs.readdirSync(folder, { withFileTypes: true })) {
    if (entry.isDirectory()) walk(path.join(folder, entry.name));
    else if (entry.name === 'page.tsx') pages.push(`/${path.relative(path.join(web, 'src/app'), folder)}`);
  }
};
walk(path.join(web, 'src/app/dashboard'));
// A page, or one record of a page such as /dashboard/reports/credit-orders under /dashboard/reports/[slug].
const isPage = (route) => pages.includes(route) || pages.some((page) => page.startsWith(`${path.posix.dirname(route)}/[`));

const guides = JSON.parse(fs.readFileSync(path.join(web, 'src/lib/guide-list.json'), 'utf8'));
const screens = new Set();
for (const { id, screens: count } of guides) {
  const folder = path.join(web, 'public/guide', id);
  const { beats } = JSON.parse(fs.readFileSync(path.join(folder, 'guide.json'), 'utf8'));
  check(beats.length === count, `guide-list.json says ${count} screens for ${id}, the guide has ${beats.length}`);
  check(fs.existsSync(path.join(folder, 'cover.webp')), `guide ${id} has no cover picture`);
  for (const beat of beats) {
    screens.add(`${id}/${beat.say}`);
    check(fs.existsSync(path.join(folder, beat.file)), `guide ${id}: picture ${beat.file} is missing`);
  }
}

const topics = new Set(HELP_TOPICS.map((topic) => topic.id));
check(topics.size === HELP_TOPICS.length, 'two help topics have the same id');
const place = (value, where) => check(value.startsWith('@') ? topics.has(value.slice(1)) : screens.has(value), `${where}: ${value} does not exist`);

for (const page of pages) check(PAGE_HELP[page], `${page} has no help: add it to PAGE_HELP`);
for (const [page, value] of Object.entries(PAGE_HELP)) {
  check(isPage(page), `PAGE_HELP names ${page}, which is not a page`);
  place(value, page);
}
for (const topic of HELP_TOPICS) {
  if (topic.guide) place(topic.guide, `topic ${topic.id}`);
  check(isPage(topic.href.split(/[?#]/)[0]), `topic ${topic.id} opens ${topic.href}, which is not a page`);
  for (const id of topic.related) check(topics.has(id), `topic ${topic.id}: related topic ${id} does not exist`);
  for (const text of [...topic.steps, ...topic.checks]) for (const [, title] of text.matchAll(/[Ss]ee “([^”]+)”/g)) check(HELP_TOPICS.some((item) => item.title === title), `topic ${topic.id} names “${title}”, which is not a topic`);
}
for (const change of CHANGES) for (const item of change.items) if (item.topic) check(topics.has(item.topic), `What's new, ${change.date}: topic ${item.topic} does not exist`);

const answers = JSON.parse(fs.readFileSync(path.join(web, 'public/guide/index.json'), 'utf8')).answers;
for (const answer of answers) if (answer.chapter) check(topics.has(answer.chapter), `guide ${answer.guide}: an answer links to topic ${answer.chapter}, which does not exist`);

if (problems.length) {
  console.error(problems.join('\n'));
  process.exit(1);
}
console.log(`good: ${pages.length} pages, ${guides.length} guides with ${screens.size} screens, ${topics.size} written topics`);
