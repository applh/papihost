import type { PluginManifest } from '../pluginManifest';

export type ExamplePluginCategory =
  | 'security'
  | 'frontend'
  | 'seo'
  | 'observability'
  | 'analytics'
  | 'compliance'
  | 'i18n'
  | 'search'
  | 'cms'
  | 'auth'
  | 'commerce'
  | 'performance'
  | 'community'
  | 'site-app';

export interface ExamplePluginDefinition {
  id: string;
  slug: string;
  name: string;
  version: string;
  category: ExamplePluginCategory;
  summary: string;
  highlights: string[];
  testScenario: string;
  manifest: PluginManifest;
  files: Record<string, string>;
}

export function createPluginDefinition(
  id: string,
  category: ExamplePluginCategory,
  summary: string,
  highlights: string[],
  testScenario: string,
  manifest: PluginManifest,
  phpCode: string,
  readme: string
): ExamplePluginDefinition {
  return {
    id,
    slug: manifest.slug,
    name: manifest.name,
    version: manifest.version,
    category,
    summary,
    highlights,
    testScenario,
    manifest,
    files: {
      'plugin.json': JSON.stringify(manifest, null, 2) + '\n',
      'plugin.php': phpCode,
      'README.md': readme,
    },
  };
}
