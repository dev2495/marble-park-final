'use client';

import { ApolloProvider } from '@apollo/client/react';
import { MotionConfig } from 'framer-motion';
import { apolloClient } from '@/lib/apollo-client';
import { ApolloErrorNotifier } from '@/components/apollo-error-notifier';

export function Providers({ children }: { children: React.ReactNode }) {
  return (
    <ApolloProvider client={apolloClient}>
      {/* Respect the "reduce motion" setting for every framer-motion animation. */}
      <MotionConfig reducedMotion="user">
        <ApolloErrorNotifier />
        {children}
      </MotionConfig>
    </ApolloProvider>
  );
}
