'use client';

import { PageCrashed } from '@/components/page-crashed';

export default function DashboardError({ error }: { error: Error & { digest?: string } }) {
  return <PageCrashed error={error} />;
}
