import type { AppRoute } from './routes';
export interface Story {
  slug: string;
  headline: string;
  displayName: string;
  location?: string;
  themes: string[];
  excerpt: string;
  body: string[];
  pullQuote?: string;
  photo?: { src: string; alt: string; caption?: string; credit?: string };
  featured: boolean;
  status: 'approved' | 'published';
  approvedDate: string;
  publishedDate?: string;
  consentNotesPublic: string;
}
export const stories: Story[];
export const storyRoutes: AppRoute[];
export function storySchema(site: string, story?: Story): Record<string, unknown>;
