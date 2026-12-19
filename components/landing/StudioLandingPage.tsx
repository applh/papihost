'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import { ArrowUpRight, Mail } from 'lucide-react';
import type { ContactTopicId } from '@/lib/contactTopics';
import ContactForm from './ContactForm';
import StudioImage from './StudioImage';

interface StudioLandingPageProps {
  contactTo: string;
  contactFrom: string;
}

const ECOSYSTEM_VENTURES: Array<{
  id: ContactTopicId;
  index: string;
  category: string;
  domain: string;
  href: string;
  headline: string;
  summary: string;
  highlights: string[];
  imageSrc: string;
  imageAlt: string;
  ctaLabel: string;
}> = [
  {
    id: 'fraise',
    index: 'Venture 01',
    category: 'Applied AI Product Lab',
    domain: 'fraise.ai.studio',
    href: 'https://fraise.ai.studio',
    headline: 'Focused AI software crafted for daily workflows.',
    summary:
      'fraise.ai.studio translates frontier language and multimodal capabilities into lightweight, fast-loading web products built for creators, operators, and small product teams.',
    highlights: [
      'Rapid iteration from model capability to resilient web product',
      'Human-in-the-loop interfaces prioritizing clarity over novelty',
      'Standards-compliant web delivery with minimal operational drag',
    ],
    imageSrc: '/images/fraise-ai-showcase.jpg',
    imageAlt:
      'Minimalist studio tabletop still life with matte ruby-berry sphere and frosted optical blocks representing fraise.ai.studio',
    ctaLabel: 'Visit fraise.ai.studio',
  },
  {
    id: 'formations',
    index: 'Venture 02',
    category: 'AI Training & Applied Learning',
    domain: 'formations.ai.studio',
    href: 'https://formations.ai.studio',
    headline: 'Practical AI training for builders and technical teams.',
    summary:
      'formations.ai.studio delivers structured workshops, hands-on engineering curricula, and applied playbooks that help organizations move from experimentation to dependable production AI.',
    highlights: [
      'Project-based engineering tracks grounded in real deployment patterns',
      'Prompt evaluation, agentic tool architecture, and safety guardrails',
      'Custom upskilling cohorts for product teams and independent builders',
    ],
    imageSrc: '/images/formations-ai-showcase.jpg',
    imageAlt:
      'Sunlit architectural seminar and technical workshop room representing formations.ai.studio',
    ctaLabel: 'Visit formations.ai.studio',
  },
];

const APPROACH_PRINCIPLES = [
  {
    title: '01. Problem-First Prototyping',
    description:
      'Every venture begins with a concrete operational bottleneck and ships working software early. AI capabilities stay anchored to measurable utility, clear latency budgets, and human oversight.',
  },
  {
    title: '02. Web Standards & Portability',
    description:
      'We build on semantic HTML5, WCAG AA accessibility, disciplined SEO architecture, and clean backend boundaries so products stay fast, crawlable, and easy to deploy across standard web hosting and cloud stacks.',
  },
  {
    title: '03. Compounding Ecosystem Loop',
    description:
      'Production lessons learned while building software at fraise.ai.studio directly shape the engineering curricula taught at formations.ai.studio—strengthening the entire applh.com studio.',
  },
];

export default function StudioLandingPage({
  contactTo,
  contactFrom,
}: StudioLandingPageProps) {
  const [selectedTopic, setSelectedTopic] = useState<ContactTopicId>('studio');

  function handleSelectVentureInquiry(topic: ContactTopicId) {
    setSelectedTopic(topic);
    const contactEl = document.getElementById('contact');
    if (contactEl) {
      contactEl.scrollIntoView({ behavior: 'smooth' });
    }
  }

  return (
    <div id="top" className="min-h-screen bg-slate-50 text-slate-900 flex flex-col">
      {/* Accessible Skip Link */}
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:top-3 focus:left-4 focus:z-50 focus:px-4 focus:py-2.5 focus:rounded-lg focus:bg-slate-900 focus:text-white focus:text-sm focus:font-medium"
      >
        Skip to main content
      </a>

      {/* Strict 3-Zone Top Bar Contract */}
      <header className="sticky top-0 z-30 h-16 bg-white/95 backdrop-blur border-b border-slate-200">
        <div className="max-w-6xl mx-auto h-full px-5 sm:px-6 lg:px-8 flex items-center justify-between gap-8">
          <a
            href="#top"
            aria-label="applh.com home"
            className="font-display text-lg font-bold tracking-tight text-slate-900 whitespace-nowrap shrink-0"
          >
            applh.com
          </a>

          <nav
            aria-label="Primary navigation"
            className="hidden md:flex items-center gap-7 text-sm font-medium text-slate-600"
          >
            <a
              href="#studio"
              className="hover:text-slate-950 hover:underline underline-offset-4 transition-colors whitespace-nowrap shrink-0"
            >
              Studio
            </a>
            <a
              href="#ecosystem"
              className="hover:text-slate-950 hover:underline underline-offset-4 transition-colors whitespace-nowrap shrink-0"
            >
              Ecosystem
            </a>
            <a
              href="#approach"
              className="hover:text-slate-950 hover:underline underline-offset-4 transition-colors whitespace-nowrap shrink-0"
            >
              Approach
            </a>
            <a
              href="#contact"
              className="hover:text-slate-950 hover:underline underline-offset-4 transition-colors whitespace-nowrap shrink-0"
            >
              Contact
            </a>
          </nav>

          <div className="flex items-center shrink-0">
            <a
              href="#contact"
              className="h-10 px-4 bg-blue-700 hover:bg-blue-800 text-white text-xs sm:text-sm font-medium rounded-lg transition-colors inline-flex items-center justify-center whitespace-nowrap shrink-0"
            >
              Start a Conversation
            </a>
          </div>
        </div>
      </header>

      <main id="main-content" className="flex-1">
        {/* Hero Section */}
        <section
          id="studio"
          aria-labelledby="hero-heading"
          className="max-w-6xl mx-auto px-5 sm:px-6 lg:px-8 pt-12 pb-16 sm:pt-16 sm:pb-20 lg:pt-20 lg:pb-24"
        >
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-10 lg:gap-12 items-stretch">
            <div className="lg:col-span-7 flex flex-col justify-center">
              <p className="text-sm font-semibold text-blue-700">
                AI Startup Studio <span aria-hidden="true">·</span>{' '}
                <span className="font-mono">applh.com</span>
              </p>

              <h1
                id="hero-heading"
                className="mt-4 font-display text-[clamp(2.25rem,4vw,3.5rem)] font-bold tracking-tight text-slate-950 leading-[1.08] max-w-2xl [text-wrap:balance]"
              >
                Building focused AI products and applied learning ecosystems.
              </h1>

              <p className="mt-5 text-base sm:text-lg text-slate-600 leading-relaxed max-w-xl">
                <strong className="font-semibold text-slate-900">applh.com</strong> is an
                independent AI startup studio designing resilient web products and hands-on AI
                training programs—connecting product craft at{' '}
                <span className="font-mono text-sm text-slate-800">fraise.ai.studio</span> with
                technical education at{' '}
                <span className="font-mono text-sm text-slate-800">formations.ai.studio</span>.
              </p>

              <div className="mt-8 flex flex-wrap items-center gap-4">
                <a
                  href="#contact"
                  className="h-11 px-6 bg-blue-700 hover:bg-blue-800 text-white text-sm font-semibold rounded-lg transition-colors inline-flex items-center justify-center whitespace-nowrap shrink-0"
                >
                  Start a Conversation
                </a>
                <a
                  href="#ecosystem"
                  className="h-11 px-5 bg-white hover:bg-slate-100 border border-slate-300 text-slate-900 text-sm font-medium rounded-lg transition-colors inline-flex items-center justify-center whitespace-nowrap shrink-0"
                >
                  Explore Ecosystem
                </a>
              </div>
            </div>

            <div className="lg:col-span-5">
              <div className="h-full min-h-[260px] lg:min-h-[380px] rounded-xl overflow-hidden border border-slate-200 bg-white">
                <StudioImage
                  src="/images/applh-studio-hero.jpg"
                  alt="Architectural sunlit workspace representing applh.com AI Startup Studio"
                  caption="applh.com — AI Startup Studio"
                  priority
                  className="w-full h-full object-cover"
                />
              </div>
            </div>
          </div>

          {/* Full-width Studio Facts Strip */}
          <dl className="mt-14 pt-8 border-t border-slate-200 grid grid-cols-1 sm:grid-cols-3 gap-6">
            <div>
              <dt className="text-xs font-medium text-slate-500">Published Domain</dt>
              <dd className="mt-1.5 font-mono text-sm font-semibold text-slate-900">
                https://applh.com
              </dd>
            </div>
            <div>
              <dt className="text-xs font-medium text-slate-500">Ecosystem Showcases</dt>
              <dd className="mt-1.5 text-sm font-semibold text-slate-900">
                <span className="font-mono">fraise.ai.studio</span>{' '}
                <span className="text-slate-400" aria-hidden="true">
                  ·
                </span>{' '}
                <span className="font-mono">formations.ai.studio</span>
              </dd>
            </div>
            <div>
              <dt className="text-xs font-medium text-slate-500">Direct Contact Desk</dt>
              <dd className="mt-1.5 font-mono text-sm font-semibold text-slate-900">
                <a
                  href={`mailto:${contactTo}`}
                  className="hover:text-blue-700 hover:underline underline-offset-4 transition-colors"
                >
                  {contactTo}
                </a>
              </dd>
            </div>
          </dl>
        </section>

        {/* Ecosystem Showcases Section */}
        <section
          id="ecosystem"
          aria-labelledby="ecosystem-heading"
          className="border-t border-slate-200 bg-white py-16 sm:py-20 lg:py-24"
        >
          <div className="max-w-6xl mx-auto px-5 sm:px-6 lg:px-8">
            <div className="max-w-2xl">
              <p className="text-sm font-semibold text-blue-700">Studio Ecosystem</p>
              <h2
                id="ecosystem-heading"
                className="mt-2 font-display text-2xl sm:text-3xl lg:text-4xl font-bold tracking-tight text-slate-950 [text-wrap:balance]"
              >
                Active ventures built and operated by applh.com
              </h2>
              <p className="mt-3 text-base text-slate-600 leading-relaxed">
                Two focused platforms serving complementary halves of applied artificial
                intelligence: shipping dedicated products and training teams to build with them.
              </p>
            </div>

            <div className="mt-12 grid grid-cols-1 lg:grid-cols-2 gap-8 items-stretch">
              {ECOSYSTEM_VENTURES.map((venture) => (
                <article
                  key={venture.id}
                  aria-labelledby={`venture-${venture.id}`}
                  className="bg-slate-50 border border-slate-200 rounded-xl overflow-hidden flex flex-col"
                >
                  <div className="aspect-[4/3] w-full overflow-hidden border-b border-slate-200 bg-slate-100">
                    <StudioImage
                      src={venture.imageSrc}
                      alt={venture.imageAlt}
                      caption={venture.domain}
                      className="w-full h-full object-cover"
                    />
                  </div>

                  <div className="p-6 sm:p-8 flex-1 flex flex-col justify-between gap-6">
                    <div>
                      <div className="flex items-center gap-2 text-xs text-slate-500">
                        <span>{venture.index}</span>
                        <span aria-hidden="true">·</span>
                        <span>{venture.category}</span>
                      </div>

                      <h3
                        id={`venture-${venture.id}`}
                        className="mt-2 font-display text-2xl font-bold tracking-tight text-slate-950"
                      >
                        <a
                          href={venture.href}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="hover:text-blue-700 transition-colors inline-flex items-center gap-1.5"
                        >
                          <span className="font-mono">{venture.domain}</span>
                          <ArrowUpRight className="w-5 h-5 text-blue-700 shrink-0" aria-hidden="true" />
                        </a>
                      </h3>

                      <p className="mt-2 text-sm font-medium text-slate-900">{venture.headline}</p>
                      <p className="mt-2.5 text-sm text-slate-600 leading-relaxed">
                        {venture.summary}
                      </p>

                      <ul className="mt-5 border-t border-slate-200 divide-y divide-slate-200 text-sm text-slate-700">
                        {venture.highlights.map((item) => (
                          <li key={item} className="py-2.5">
                            {item}
                          </li>
                        ))}
                      </ul>
                    </div>

                    <div className="pt-2 flex flex-wrap items-center gap-4">
                      <a
                        href={venture.href}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="h-10 px-4 bg-slate-900 hover:bg-slate-800 text-white text-sm font-medium rounded-lg transition-colors inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
                      >
                        <span>{venture.ctaLabel}</span>
                        <ArrowUpRight className="w-4 h-4 shrink-0" aria-hidden="true" />
                      </a>

                      <button
                        type="button"
                        onClick={() => handleSelectVentureInquiry(venture.id)}
                        className="h-10 px-3 text-sm font-medium text-blue-700 hover:text-blue-900 hover:underline underline-offset-4 transition-colors whitespace-nowrap shrink-0"
                      >
                        Inquire about {venture.domain}
                      </button>
                    </div>
                  </div>
                </article>
              ))}
            </div>
          </div>
        </section>

        {/* Studio Approach Section */}
        <section
          id="approach"
          aria-labelledby="approach-heading"
          className="border-t border-slate-200 bg-slate-50 py-16 sm:py-20 lg:py-24"
        >
          <div className="max-w-6xl mx-auto px-5 sm:px-6 lg:px-8">
            <div className="max-w-2xl">
              <p className="text-sm font-semibold text-blue-700">Studio Approach</p>
              <h2
                id="approach-heading"
                className="mt-2 font-display text-2xl sm:text-3xl lg:text-4xl font-bold tracking-tight text-slate-950 [text-wrap:balance]"
              >
                Engineering discipline built on open web standards
              </h2>
            </div>

            <div className="mt-10 border-t border-slate-200 divide-y divide-slate-200">
              {APPROACH_PRINCIPLES.map((principle) => (
                <div
                  key={principle.title}
                  className="py-8 grid grid-cols-1 md:grid-cols-12 gap-4 md:gap-8 items-start"
                >
                  <h3 className="md:col-span-4 font-display text-lg font-semibold text-slate-950">
                    {principle.title}
                  </h3>
                  <p className="md:col-span-8 text-base text-slate-600 leading-relaxed max-w-2xl">
                    {principle.description}
                  </p>
                </div>
              ))}
            </div>
          </div>
        </section>

        {/* Contact Section */}
        <section
          id="contact"
          aria-labelledby="contact-heading"
          className="border-t border-slate-200 bg-white py-16 sm:py-20 lg:py-24"
        >
          <div className="max-w-6xl mx-auto px-5 sm:px-6 lg:px-8">
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-10 lg:gap-12 items-start">
              <div className="lg:col-span-5 space-y-6">
                <div>
                  <p className="text-sm font-semibold text-blue-700">Contact applh.com</p>
                  <h2
                    id="contact-heading"
                    className="mt-2 font-display text-2xl sm:text-3xl font-bold tracking-tight text-slate-950 [text-wrap:balance]"
                  >
                    Start a conversation with our studio team.
                  </h2>
                  <p className="mt-3 text-base text-slate-600 leading-relaxed">
                    Whether you are exploring an AI venture partnership, testing a product on{' '}
                    <span className="font-mono text-sm text-slate-800">fraise.ai.studio</span>, or
                    planning team training via{' '}
                    <span className="font-mono text-sm text-slate-800">formations.ai.studio</span>,
                    write to us directly.
                  </p>
                </div>

                <div className="pt-6 border-t border-slate-200 space-y-4 text-sm">
                  <div>
                    <div className="text-xs font-medium text-slate-500">Direct Email</div>
                    <a
                      href={`mailto:${contactTo}`}
                      className="mt-1 font-mono font-semibold text-blue-700 hover:text-blue-900 hover:underline underline-offset-4 inline-flex items-center gap-2"
                    >
                      <Mail className="w-4 h-4 shrink-0" aria-hidden="true" />
                      <span>{contactTo}</span>
                    </a>
                  </div>

                  <div>
                    <div className="text-xs font-medium text-slate-500">Configured Mail Routing</div>
                    <p className="mt-1 text-xs text-slate-600 leading-relaxed">
                      Sender (<span className="font-mono text-slate-800">{contactFrom}</span>) and
                      recipient (<span className="font-mono text-slate-800">{contactTo}</span>)
                      resolve from environment variables or{' '}
                      <span className="font-mono text-slate-800">config.php</span>, defaulting to{' '}
                      <span className="font-mono text-slate-800">contact@applh.com</span>.
                    </p>
                  </div>
                </div>
              </div>

              <div className="lg:col-span-7">
                <ContactForm
                  recipientEmail={contactTo}
                  selectedTopic={selectedTopic}
                  onTopicChange={setSelectedTopic}
                />
              </div>
            </div>
          </div>
        </section>
      </main>

      {/* Quiet Footer */}
      <footer className="border-t border-slate-200 bg-slate-50 py-10">
        <div className="max-w-6xl mx-auto px-5 sm:px-6 lg:px-8 flex flex-col sm:flex-row sm:items-center justify-between gap-6 text-sm text-slate-600">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-display font-bold text-slate-900">applh.com</span>
            <span aria-hidden="true">·</span>
            <span>AI Startup Studio</span>
            <span aria-hidden="true">·</span>
            <span>&copy; {new Date().getUTCFullYear()}</span>
          </div>

          <nav aria-label="Footer navigation" className="flex flex-wrap items-center gap-5">
            <a
              href="https://fraise.ai.studio"
              target="_blank"
              rel="noopener noreferrer"
              className="font-mono text-xs text-slate-700 hover:text-slate-950 hover:underline underline-offset-4"
            >
              fraise.ai.studio
            </a>
            <a
              href="https://formations.ai.studio"
              target="_blank"
              rel="noopener noreferrer"
              className="font-mono text-xs text-slate-700 hover:text-slate-950 hover:underline underline-offset-4"
            >
              formations.ai.studio
            </a>
            <a
              href={`mailto:${contactTo}`}
              className="font-mono text-xs text-slate-700 hover:text-slate-950 hover:underline underline-offset-4"
            >
              {contactTo}
            </a>
            <Link
              href="/console"
              className="text-xs text-slate-500 hover:text-slate-900 hover:underline underline-offset-4"
            >
              Host Console
            </Link>
          </nav>
        </div>
      </footer>
    </div>
  );
}
