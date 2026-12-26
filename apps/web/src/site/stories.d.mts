import type { AppRoute } from './routes';
interface StoryPhoto {
  src: string;
  alt: string;
  caption?: string;
  credit?: string;
  approvedDate: string;
}

export interface Story {
  slug: string;
  headline: string;
  displayName: string;
  location?: string;
  themes: string[];
  excerpt: string;
  body: string[];
  pullQuote?: string;
  photo?: StoryPhoto;
  gallery?: StoryPhoto[];
  featured: boolean;
  status: 'approved' | 'published';
  approvedDate: string;
  publishedDate?: string;
  consentNotesPublic: string;
}
export const stories: Story[];
export const storyRoutes: AppRoute[];
export function storySchema(site: string, story?: Story): Record<string, unknown>;
