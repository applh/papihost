'use client';

import React, { useMemo, useState } from 'react';
import { ArrowRight, BookOpen, CheckCircle2, Search, ShieldCheck, XCircle } from 'lucide-react';
import {
  MARIADB_BEST_PRACTICES,
  MARIADB_USE_CASE_CATEGORY_LABELS,
  MARIADB_USE_CASE_PROJECTS,
  SQLITE_VS_MARIADB_MATRIX,
  type MariaDbBestPractice,
  type MariaDbUseCaseCategory,
  type MariaDbUseCaseProject,
} from '@/lib/mariadbCatalog';

interface MariaDbGuideTabProps {
  onApplyTemplate?: (project: MariaDbUseCaseProject) => void;
  onOpenConsoleDatabase?: () => void;
}

export default function MariaDbGuideTab({
  onApplyTemplate,
  onOpenConsoleDatabase,
}: MariaDbGuideTabProps) {
  const [practiceCategory, setPracticeCategory] = useState<
    'All' | MariaDbBestPractice['category']
  >('All');
  const [projectCategory, setProjectCategory] = useState<'all' | MariaDbUseCaseCategory>('all');
  const [projectQuery, setProjectQuery] = useState('');

  const filteredPractices = useMemo(() => {
    if (practiceCategory === 'All') return MARIADB_BEST_PRACTICES;
    return MARIADB_BEST_PRACTICES.filter((p) => p.category === practiceCategory);
  }, [practiceCategory]);

  const filteredProjects = useMemo(() => {
    const q = projectQuery.trim().toLowerCase();
    return MARIADB_USE_CASE_PROJECTS.filter((project) => {
      if (projectCategory !== 'all' && project.category !== projectCategory) return false;
      if (!q) return true;
      const hay = [
        project.title,
        project.whyMariaDb,
        project.recommendedGrantPattern,
        ...project.projectExamples,
        ...project.coreTables,
      ]
        .join(' ')
        .toLowerCase();
      return hay.includes(q);
    });
  }, [projectCategory, projectQuery]);

  return (
    <div className="space-y-6">
      {/* Section 1: SQLite vs MariaDB Decision Matrix */}
      <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <div className="text-xs font-mono text-blue-700 font-medium">
              docs/mariadb/README.md
            </div>
            <h2 className="font-display text-base font-semibold text-slate-900 mt-0.5">
              SQLite vs MariaDB on Shared Hosting
            </h2>
            <p className="text-xs text-slate-600 mt-0.5">
              Keep SQLite for lightweight per-site stores and personal workspaces; move to MariaDB
              for concurrent writers, relational scale, or cross-site data sharing.
            </p>
          </div>
          {onOpenConsoleDatabase && (
            <button
              type="button"
              onClick={onOpenConsoleDatabase}
              className="h-9 px-3.5 bg-blue-600 hover:bg-blue-700 text-white text-xs font-medium rounded-lg transition-colors inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 self-start sm:self-center"
            >
              <span>Manage MariaDB Credentials</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          )}
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50/70 text-slate-500">
                <th className="py-2.5 px-5 font-medium whitespace-nowrap">Dimension</th>
                <th className="py-2.5 px-4 font-medium">SQLite (Per-Domain / Workspace)</th>
                <th className="py-2.5 px-4 font-medium">MariaDB (Shared Host InnoDB)</th>
                <th className="py-2.5 px-5 font-medium">Architectural Guidance</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {SQLITE_VS_MARIADB_MATRIX.map((row) => (
                <tr key={row.dimension} className="align-top hover:bg-slate-50/50">
                  <td className="py-3 px-5 font-semibold text-slate-900 whitespace-nowrap">
                    {row.dimension}
                  </td>
                  <td className="py-3 px-4 text-slate-600 leading-relaxed">{row.sqlite}</td>
                  <td className="py-3 px-4 text-slate-800 leading-relaxed">{row.mariadb}</td>
                  <td className="py-3 px-5 text-slate-600 leading-relaxed">{row.guidance}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {/* Section 2: Best Practices & Security Guardrails */}
      <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <ShieldCheck className="w-4 h-4 text-blue-600 shrink-0" />
            <div>
              <h2 className="font-display text-base font-semibold text-slate-900">
                Shared-Hosting MariaDB Best Practices
              </h2>
              <p className="text-xs text-slate-500">
                Operational guardrails for IONOS, cPanel, OVH, Hostinger, o2switch, and Plesk.
              </p>
            </div>
          </div>

          <div className="inline-flex flex-wrap items-center gap-1 p-0.5 bg-slate-100 rounded-lg self-start">
            {(['All', 'Security', 'Performance', 'Architecture', 'Operations'] as const).map(
              (cat) => (
                <button
                  key={cat}
                  type="button"
                  onClick={() => setPracticeCategory(cat)}
                  className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                    practiceCategory === cat
                      ? 'bg-white text-slate-900 shadow-sm'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {cat}
                </button>
              )
            )}
          </div>
        </div>

        <div className="divide-y divide-slate-200">
          {filteredPractices.map((practice) => (
            <article key={practice.id} className="p-5 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="font-display text-sm font-semibold text-slate-900">
                  {practice.title}
                </h3>
                <span className="font-mono text-[11px] text-blue-700 font-medium">
                  {practice.category}
                </span>
              </div>
              <p className="text-xs text-slate-600 leading-relaxed">{practice.summary}</p>
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 pt-2 border-t border-slate-100 text-xs">
                <div className="space-y-1">
                  <div className="font-medium text-emerald-700 inline-flex items-center gap-1.5">
                    <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                    <span>Recommended Pattern</span>
                  </div>
                  <p className="text-slate-600 leading-relaxed">{practice.recommendation}</p>
                </div>
                <div className="space-y-1">
                  <div className="font-medium text-rose-700 inline-flex items-center gap-1.5">
                    <XCircle className="w-3.5 h-3.5 shrink-0" />
                    <span>Avoid on Shared Hosting</span>
                  </div>
                  <p className="text-slate-600 leading-relaxed">{practice.antiPattern}</p>
                </div>
              </div>
            </article>
          ))}
        </div>
      </section>

      {/* Section 3: Popular Use Cases & Real-World Projects */}
      <section className="space-y-4">
        <div className="bg-white border border-slate-200 rounded-xl p-5 flex flex-col lg:flex-row lg:items-end justify-between gap-4">
          <div className="space-y-1">
            <div className="flex items-center gap-2 text-xs text-slate-500">
              <BookOpen className="w-3.5 h-3.5 text-blue-600" />
              <span className="font-mono tabular-nums">
                {filteredProjects.length} / {MARIADB_USE_CASE_PROJECTS.length} blueprints
              </span>
            </div>
            <h2 className="font-display text-base font-semibold text-slate-900">
              Popular MariaDB Use Cases &amp; Project Blueprints
            </h2>
            <p className="text-xs text-slate-600">
              Proven multi-site and WebApp architectures that pair PapiHost static caching with
              shared-hosting MariaDB databases.
            </p>
          </div>

          <div className="flex flex-wrap sm:flex-nowrap items-center gap-2.5 shrink-0">
            <select
              aria-label="Filter projects by category"
              value={projectCategory}
              onChange={(e) =>
                setProjectCategory(e.target.value as 'all' | MariaDbUseCaseCategory)
              }
              className="h-9 px-2.5 text-xs bg-white border border-slate-300 rounded-lg text-slate-900 focus:outline-none focus:border-blue-600"
            >
              <option value="all">All Categories</option>
              {(Object.keys(MARIADB_USE_CASE_CATEGORY_LABELS) as MariaDbUseCaseCategory[]).map(
                (cat) => (
                  <option key={cat} value={cat}>
                    {MARIADB_USE_CASE_CATEGORY_LABELS[cat]}
                  </option>
                )
              )}
            </select>

            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="search"
                aria-label="Search MariaDB project use cases"
                value={projectQuery}
                onChange={(e) => setProjectQuery(e.target.value)}
                placeholder="Search ecommerce, LMS, CRM..."
                className="h-9 pl-8 pr-3 w-52 text-xs bg-white border border-slate-300 rounded-lg text-slate-900 focus:outline-none focus:border-blue-600"
              />
            </div>
          </div>
        </div>

        {filteredProjects.length === 0 ? (
          <div className="bg-white border border-slate-200 rounded-xl p-8 text-center text-xs text-slate-500">
            No project blueprints match your search. Clear the filter to view all 8 MariaDB use
            cases.
          </div>
        ) : (
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            {filteredProjects.map((project) => (
              <article
                key={project.id}
                className="bg-white border border-slate-200 rounded-xl p-5 flex flex-col justify-between gap-4"
              >
                <div className="space-y-3">
                  <div className="flex items-start justify-between gap-3">
                    <div className="space-y-1">
                      <div className="text-[11px] text-slate-500 flex flex-wrap items-center gap-1.5">
                        <span className="font-medium text-blue-700">
                          {MARIADB_USE_CASE_CATEGORY_LABELS[project.category]}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span className="font-mono text-slate-600">
                          {project.templateProfile.alias}
                        </span>
                      </div>
                      <h3 className="font-display text-sm font-semibold text-slate-900">
                        {project.title}
                      </h3>
                    </div>

                    {onApplyTemplate && (
                      <button
                        type="button"
                        onClick={() => onApplyTemplate(project)}
                        className="h-8 px-3 bg-slate-900 hover:bg-slate-800 text-white text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0"
                      >
                        Use as Template
                      </button>
                    )}
                  </div>

                  <ul className="space-y-1 text-xs text-slate-600">
                    {project.projectExamples.map((example) => (
                      <li key={example}>· {example}</li>
                    ))}
                  </ul>

                  <div className="pt-2.5 border-t border-slate-100 space-y-2 text-xs">
                    <div>
                      <span className="font-medium text-slate-800">Why MariaDB: </span>
                      <span className="text-slate-600 leading-relaxed">{project.whyMariaDb}</span>
                    </div>
                    <div>
                      <span className="font-medium text-slate-800">Grant Pattern: </span>
                      <span className="text-slate-600 leading-relaxed">
                        {project.recommendedGrantPattern}
                      </span>
                    </div>
                  </div>
                </div>

                <div className="pt-3 border-t border-slate-100 space-y-1.5 text-[11px]">
                  <div className="font-mono text-slate-600">
                    Tables: {project.coreTables.join(', ')}
                  </div>
                  <div className="font-mono tabular-nums text-slate-500">
                    {project.sizingEstimate}
                  </div>
                </div>
              </article>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
