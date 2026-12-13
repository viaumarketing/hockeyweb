import type { Metadata } from 'next';
import { PolicyPage } from '@/components/platform/PolicyPage';

export const metadata: Metadata = { title: 'Privacy policy' };

export default function PrivacyPage() {
  return <PolicyPage kind="privacy" />;
}
