import type { Metadata } from 'next';
import { PolicyPage } from '@/components/platform/PolicyPage';

export const metadata: Metadata = { title: 'Terms of service' };

export default function TermsPage() {
  return <PolicyPage kind="terms" />;
}
