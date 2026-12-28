'use client';

import { PageCrashed } from '@/components/page-crashed';

export default function AppError({ error }: { error: Error & { digest?: string } }) {
  return <PageCrashed error={error} />;
}
