export type SampleCategory = 'ai' | 'real';

export interface SampleAsset {
  id: string;
  title: string;
  filename: string;
  url: string;
  mimeType: string;
  category: SampleCategory;
  label: 'AI Generated' | 'Real Photo';
  description: string;
}

export const SAMPLE_ASSETS: readonly SampleAsset[] = [
  {
    id: 'ai-couple',
    title: 'AI Couple',
    filename: 'couple.jpg',
    url: '/assets/ai/couple.jpg',
    mimeType: 'image/jpeg',
    category: 'ai',
    label: 'AI Generated',
    description: 'Synthetic portrait exhibiting generative smoothness and spectral grid cues.',
  },
  {
    id: 'ai-road',
    title: 'AI Road',
    filename: 'road.jpg',
    url: '/assets/ai/road.jpg',
    mimeType: 'image/jpeg',
    category: 'ai',
    label: 'AI Generated',
    description: 'Synthetic landscape useful for inspecting high-frequency upsampling artifacts.',
  },
  {
    id: 'real-bird',
    title: 'Real Bird',
    filename: 'bird.jpg',
    url: '/assets/real/bird.jpg',
    mimeType: 'image/jpeg',
    category: 'real',
    label: 'Real Photo',
    description: 'Authentic camera photograph with natural sensor noise and radial roll-off.',
  },
  {
    id: 'real-house',
    title: 'Real House',
    filename: 'house.jpg',
    url: '/assets/real/house.jpg',
    mimeType: 'image/jpeg',
    category: 'real',
    label: 'Real Photo',
    description: 'Authentic architectural photograph for baseline metadata and spectrum comparison.',
  },
] as const;
