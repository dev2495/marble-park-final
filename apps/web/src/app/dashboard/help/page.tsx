'use client';

import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { ArrowRight, CheckCircle2, ChevronDown, Download, PlayCircle, Search } from 'lucide-react';
import { CHANGES, guideLink, HELP_TOPICS, type HelpTopic } from '@/lib/help-content';
import GUIDES from '@/lib/guide-list.json';

const ROLES = ['Everyone', 'Sales', 'Sales Manager', 'Office', 'Inventory', 'Dispatch', 'Owner'];
const guideOf = (topic: HelpTopic) => topic.guide?.split('/')[0];
const button = 'inline-flex h-10 items-center rounded-md px-4 text-sm font-semibold';
const red = `${button} bg-[var(--brand-700)] text-white`;
const plain = `${button} border border-[var(--line)] bg-[var(--surface)] text-[var(--ink)]`;

function Topic({ topic, open, onToggle }: { topic: HelpTopic; open: boolean; onToggle: (open: boolean) => void }) {
  return (
    <details id={topic.id} open={open} onToggle={(event) => onToggle(event.currentTarget.open)} className="group scroll-mt-36 sm:scroll-mt-24 rounded-md border border-[var(--line)] bg-[var(--surface)] open:border-[var(--brand-300)]">
      <summary className="flex cursor-pointer list-none items-start gap-3 p-4">
        <span className="min-w-0 flex-1">
          <span className="block text-base font-semibold text-[var(--ink)]">{topic.title}</span>
          <span className="mt-1 block text-sm leading-6 text-[var(--ink-3)]">{topic.summary}</span>
        </span>
        <ChevronDown className="mt-1 h-5 w-5 shrink-0 text-[var(--ink-4)] transition group-open:rotate-180" aria-hidden="true" />
      </summary>
      {open ? (
        <div className="border-t border-[var(--line)] p-4">
          <ol className="stack-3">
            {topic.steps.map((step, index) => (
              <li key={step} className="grid grid-cols-[1.75rem_1fr] gap-2 text-sm leading-6 text-[var(--ink-2)]">
                <span className="grid h-6 w-6 place-items-center rounded-full bg-[var(--ink)] text-xs font-semibold text-[var(--surface)]">{index + 1}</span>
                <span>{step}</span>
              </li>
            ))}
          </ol>
          {topic.examples?.map((example) => <p key={example} className="mt-4 rounded-md border border-[var(--line)] bg-[var(--bg-soft)] p-3 text-sm leading-6 text-[var(--ink-2)]"><b>Example.</b> {example}</p>)}
          {topic.checks.length ? (
            <div className="mt-4 stack-2">
              <p className="text-sm font-semibold text-[var(--ink)]">Good to know</p>
              {topic.checks.map((check) => <p key={check} className="flex gap-2 text-sm leading-6 text-[var(--ink-3)]"><CheckCircle2 className="mt-1 h-4 w-4 shrink-0 text-[var(--success)]" aria-hidden="true" />{check}</p>)}
            </div>
          ) : null}
          <div className="mt-4 flex flex-wrap gap-2">
            {topic.guide ? <a href={guideLink(topic.guide)} target="_blank" rel="noreferrer" className={red}><PlayCircle className="mr-2 h-4 w-4" aria-hidden="true" />Show me on the screen</a> : null}
            <Link href={topic.href} className={plain}>Open the page<ArrowRight className="ml-2 h-4 w-4" aria-hidden="true" /></Link>
          </div>
          {topic.related.length ? (
            <p className="mt-4 text-sm leading-7 text-[var(--ink-3)]">See also: {topic.related.map((id, index) => <span key={id}>{index ? ', ' : ''}<a href={`#${id}`} className="font-medium text-[var(--brand-700)] underline underline-offset-2">{HELP_TOPICS.find((item) => item.id === id)?.title}</a></span>)}</p>
          ) : null}
        </div>
      ) : null}
    </details>
  );
}

export default function HelpPage() {
  const [query, setQuery] = useState('');
  const [role, setRole] = useState('Everyone');
  const [opened, setOpened] = useState('');

  useEffect(() => {
    const read = () => {
      const id = window.location.hash.slice(1);
      if (!HELP_TOPICS.some((topic) => topic.id === id)) return;
      setQuery('');
      setRole('Everyone');
      setOpened(id);
      requestAnimationFrame(() => requestAnimationFrame(() => document.getElementById(id)?.scrollIntoView()));
    };
    read();
    window.addEventListener('hashchange', read);
    return () => window.removeEventListener('hashchange', read);
  }, []);

  const typed = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const mine = (roles: string[]) => role === 'Everyone' || roles.includes(role);
  const found = useMemo(() => {
    const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
    return HELP_TOPICS.filter((topic) => {
      const text = [topic.title, topic.summary, ...topic.steps, ...topic.checks].join(' ').toLowerCase();
      return (role === 'Everyone' || topic.roles.includes(role)) && words.every((word) => text.includes(word));
    });
  }, [query, role]);
  const guides = GUIDES.filter((guide) => mine(guide.roles) && typed.every((word) => `${guide.title} ${guide.sub}`.toLowerCase().includes(word)));
  const groups = [
    ...GUIDES.map((guide) => ({ id: guide.id, title: guide.title, topics: found.filter((topic) => guideOf(topic) === guide.id) })),
    { id: 'more', title: 'More', topics: found.filter((topic) => !topic.guide) },
  ].filter((group) => group.topics.length);

  return (
    <div className="stack-8 pb-12">
      <section className="flex flex-col gap-4 border-b border-[var(--line)] pb-6 pt-2 lg:flex-row lg:items-end lg:justify-between">
        <div className="max-w-2xl">
          <h1 className="mp-page-title">Help</h1>
          <p className="mp-page-sub">Watch a guide on the real screens, or read the steps. The ? at the top of any page opens the help for that page.</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <a href="/guide/index.html" target="_blank" rel="noreferrer" className={red}><PlayCircle className="mr-2 h-4 w-4" aria-hidden="true" />Open all guides</a>
          <a href="/help/Marble-Park-ERP-User-Guide.pdf" target="_blank" rel="noreferrer" className={plain}><Download className="mr-2 h-4 w-4" aria-hidden="true" />Printable manual (PDF)</a>
        </div>
      </section>

      <section className="stack-3" aria-label="Find help">
        <label className="flex h-11 items-center rounded-md border border-[var(--line)] bg-[var(--surface)] px-3">
          <Search className="mr-2 h-4 w-4 text-[var(--ink-4)]" aria-hidden="true" />
          <input type="search" value={query} onChange={(event) => setQuery(event.target.value)} aria-label="Search the help" placeholder="Search: advance, shade, return, label" className="w-full bg-transparent text-sm outline-hidden" />
        </label>
        <div className="flex gap-2 overflow-x-auto pb-1" role="group" aria-label="I work as">
          {ROLES.map((item) => <button key={item} type="button" aria-pressed={role === item} onClick={() => setRole(item)} className={`h-9 shrink-0 rounded-md border px-3 text-sm font-semibold ${role === item ? 'border-[var(--ink)] bg-[var(--ink)] text-[var(--surface)]' : 'border-[var(--line)] text-[var(--ink-3)]'}`}>{item}</button>)}
        </div>
      </section>

      {guides.length ? (
        <section aria-labelledby="watch">
          <h2 id="watch" className="text-xl font-semibold text-[var(--ink)]">Watch and learn</h2>
          <p className="mt-1 text-sm text-[var(--ink-3)]">In English, हिन्दी and ગુજરાતી. Press play, or try it yourself.</p>
          <ul className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-4">
            {guides.map((guide) => (
              <li key={guide.id}>
                <a href={guideLink(guide.id)} target="_blank" rel="noreferrer" className="flex h-full gap-3 overflow-hidden rounded-md border border-[var(--line)] bg-[var(--surface)] hover:border-[var(--brand-300)] sm:block">
                  <img src={`/guide/${guide.id}/cover.webp`} alt="" loading="lazy" width={640} height={376} className="h-auto w-32 shrink-0 self-start sm:w-full" />
                  <span className="block py-3 pr-3 sm:p-4">
                    <span className="block font-semibold text-[var(--ink)]">{guide.title}</span>
                    <span className="mt-1 hidden text-sm leading-6 text-[var(--ink-3)] sm:block">{guide.sub}</span>
                    <span className="mt-1 block text-sm text-[var(--ink-4)]">{guide.screens} screens</span>
                  </span>
                </a>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      <section aria-labelledby="read">
        <h2 id="read" className="text-xl font-semibold text-[var(--ink)]">Read the steps</h2>
        {groups.length ? groups.map((group) => (
          <div key={group.id} className="mt-5">
            <h3 className="text-sm font-semibold text-[var(--ink-3)]">{group.title}</h3>
            <div className="mt-2 grid items-start gap-3 xl:grid-cols-2">
              {group.topics.map((topic) => <Topic key={topic.id} topic={topic} open={opened === topic.id} onToggle={(open) => setOpened((now) => (open ? topic.id : now === topic.id ? '' : now))} />)}
            </div>
          </div>
        )) : <p className="mt-3 text-sm text-[var(--ink-3)]">Nothing found. Try one simple word, like quote or tile.</p>}
      </section>

      <section aria-labelledby="changes">
        <h2 id="changes" className="text-xl font-semibold text-[var(--ink)]">What&apos;s new</h2>
        <div className="mt-3 stack-3">
          {CHANGES.map((change, index) => (
            <details key={change.date} open={index === 0} className="group rounded-md border border-[var(--line)] bg-[var(--surface)]">
              <summary className="flex cursor-pointer list-none items-center gap-3 p-4">
                <span className="min-w-0 flex-1"><span className="block font-semibold text-[var(--ink)]">{change.date}</span><span className="block text-sm text-[var(--ink-3)]">{change.text}</span></span>
                <ChevronDown className="h-5 w-5 shrink-0 text-[var(--ink-4)] transition group-open:rotate-180" aria-hidden="true" />
              </summary>
              <ul className="stack-2 border-t border-[var(--line)] p-4 text-sm leading-6 text-[var(--ink-2)]">
                {change.items.map((item) => <li key={item.text}>{item.text}{item.topic ? <> <a href={`#${item.topic}`} className="font-medium text-[var(--brand-700)] underline underline-offset-2">Steps</a></> : null}</li>)}
              </ul>
            </details>
          ))}
        </div>
      </section>
    </div>
  );
}
