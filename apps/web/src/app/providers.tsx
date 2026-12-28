'use client';

import { ApolloProvider } from '@apollo/client/react';
import { apolloClient } from '@/lib/apollo-client';
import { ApolloErrorNotifier } from '@/components/apollo-error-notifier';

export function Providers({ children }: { children: React.ReactNode }) {
  return (
    <ApolloProvider client={apolloClient}>
      <ApolloErrorNotifier />
      {children}
    </ApolloProvider>
  );
}
