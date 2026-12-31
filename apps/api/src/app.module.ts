import { Module } from '@nestjs/common';
import { GraphQLError } from 'graphql';
import { ConfigModule } from '@nestjs/config';
import { GraphQLModule } from '@nestjs/graphql';
import { ApolloDriver, ApolloDriverConfig } from '@nestjs/apollo';
import { PrismaModule } from './modules/prisma/prisma.module';
import { PrismaService } from './modules/prisma/prisma.service';
import { buildLoaders } from './modules/common/dataloaders';
import { AuthModule } from './modules/auth/auth.module';
import { UsersModule } from './modules/users/users.module';
import { CustomersModule } from './modules/customers/customers.module';
import { LeadsModule } from './modules/leads/leads.module';
import { QuotesModule } from './modules/quotes/quotes.module';
import { InventoryModule } from './modules/inventory/inventory.module';
import { DispatchModule } from './modules/dispatch/dispatch.module';
import { TransportModule } from './modules/transport/transport.module';
import { DashboardsModule } from './modules/dashboards/dashboards.module';
import { DocumentsModule } from './modules/documents/documents.module';
import { ImportsModule } from './modules/imports/imports.module';
import { ProductsModule } from './modules/products/products.module';
import { OwnerReportsModule } from './modules/owner-reports/owner-reports.module';
import { SystemModule } from './modules/system/system.module';
import { NotificationsModule } from './modules/notifications/notifications.module';
import { ProcurementModule } from './modules/procurement/procurement.module';
import { OperationsModule } from './modules/operations/operations.module';
import { AuditModule } from './modules/audit/audit.module';
import { IntentsModule } from './modules/intents/intents.module';
import { ReceivablesModule } from './modules/receivables/receivables.module';
import { ReportingModule } from './modules/reporting/reporting.module';
import { graphqlLimitRule, graphqlMaxTokens, rootFields } from './modules/common/graphql-limits';
import { HealthController } from './health.controller';

import { SearchModule } from './modules/search/search.module';
import { FollowUpsModule } from './modules/follow-ups/follow-ups.module';
import { AssetsModule } from './modules/assets/assets.module';
import { FulfilmentModule } from './modules/fulfilment/fulfilment.module';
import { BillingPartiesModule } from './modules/billing-parties/billing-parties.module';
import { SupplierReturnsModule } from './modules/supplier-returns/supplier-returns.module';
import { ReasonsModule } from './modules/reasons/reasons.module';
import { CounterSaleModule } from './modules/counter-sale/counter-sale.module';
import { WebsiteModule } from './modules/website/website.module';
import { WarehouseModule } from './modules/warehouse/warehouse.module';
import { AccountsModule } from './modules/accounts/accounts.module';
import { databaseErrorReply } from './modules/common/database-error';
import { stripSecrets } from './modules/common/public-user';
import { getSessionUser } from './modules/auth/session-context';
import { dispatchMayRun, isDispatchUser, textWithoutMoney, withoutMoney } from './modules/auth/dispatch-view';

/** A Prisma client error (unique key, foreign key, timeout ...) rather than a message meant for staff. */
export function isDatabaseError(error: any) {
  const name = String(error?.name || error?.constructor?.name || '');
  // The database driver's own errors reach us unwrapped when a transaction starts or ends.
  return /^(PrismaClient|DriverAdapter)/.test(name)
    || /^(timeout exceeded when trying to connect|Connection terminated)/.test(String(error?.message || ''));
}

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true }),
    GraphQLModule.forRootAsync<ApolloDriverConfig>({
      driver: ApolloDriver,
      imports: [PrismaModule],
      inject: [PrismaService],
      useFactory: (prisma: PrismaService) => ({
        autoSchemaFile: true,
        // Depth and size limit per request (see graphql-limits.ts).
        validationRules: [graphqlLimitRule],
        parseOptions: { maxTokens: graphqlMaxTokens() },
        // The production API is browser-cookie authenticated. Keep schema
        // discovery and the interactive IDE unavailable on the public edge.
        graphiql: process.env.NODE_ENV !== 'production',
        introspection: process.env.NODE_ENV !== 'production',
        // Per-request DataLoaders prevent N+1 hits on hot relations
        // (Quote.customer, Quote.owner, Quote.lead, Lead.customer, Lead.owner).
        // Loaders are constructed fresh for each request so cached rows never
        // leak between users/sessions.
        context: ({ req, res }: any) => ({ req, res, requestId: req.requestId, loaders: buildLoaders(prisma) }),
        formatError: (formattedError: any, error: any) => {
          const original = error?.originalError;
          // Database errors (Prisma) are for the log, not the screen: staff saw raw
          // "prisma.pickLine.create() ... Unique constraint" text on 1 Dec 2026.
          if (isDatabaseError(original) || /prisma\.\w+\.\w+\(\)\s*invocation/i.test(String(formattedError?.message || ''))) {
            console.error('[graphql] database error', formattedError?.extensions?.requestId || '', original?.code || '', formattedError?.message);
            const reply = databaseErrorReply(original?.code);
            return {
              ...formattedError,
              message: reply.message,
              extensions: { ...(formattedError.extensions || {}), code: reply.code, ...(original?.code ? { dbCode: original.code } : {}) },
            };
          }
          const response = typeof original?.getResponse === 'function'
            ? original.getResponse()
            : formattedError?.extensions?.originalError;
          if (!response || typeof response !== 'object') return formattedError;
          const diagnosticKeys = ['code', 'field', 'lineKey', 'remediation', 'maximumPreTaxNetRate'];
          const diagnostics = diagnosticKeys.reduce((result: any, key) => {
            if (response[key] !== undefined) result[key] = response[key];
            return result;
          }, {});
          return {
            ...formattedError,
            message: typeof response.message === 'string' ? response.message : formattedError.message,
            extensions: { ...(formattedError.extensions || {}), ...diagnostics },
          };
        },
        plugins: [{
          async requestDidStart() {
            return {
              // The Dispatch role runs only what it needs (auth/dispatch-view.ts).
              async didResolveOperation({ document, operation, contextValue }: any) {
                const user = await getSessionUser(prisma, contextValue).catch(() => null);
                if (!isDispatchUser(user)) return;
                contextValue.withoutMoney = true;
                const refused = rootFields(document, operation).filter((field) => !dispatchMayRun(field));
                if (refused.length) throw new GraphQLError('This action is restricted', { extensions: { code: 'FORBIDDEN', fields: refused, http: { status: 200 } } });
              },
              async didEncounterErrors({ errors, contextValue }: any) {
                const requestId = contextValue?.requestId;
                if (!requestId) return;
                for (const error of errors || []) {
                  error.extensions = { ...(error.extensions || {}), requestId };
                }
              },
              async willSendResponse({ response, operationName, contextValue }: any) {
                if (response?.body?.kind !== 'single') return;
                const removed = stripSecrets(response.body.singleResult?.data);
                if (contextValue?.withoutMoney) {
                  const single = response.body.singleResult;
                  if (single?.data) single.data = withoutMoney(single.data);
                  for (const error of single?.errors || []) error.message = textWithoutMoney(String(error.message || ''));
                }
                if (removed) console.error(`[graphql] removed ${removed} sign-in secret(s) from the reply to ${operationName || 'an unnamed request'} ${contextValue?.requestId || ''}`);
              },
            };
          },
        }],
      }),
    }),
    PrismaModule,
    AssetsModule,
    AuthModule,
    UsersModule,
    ProductsModule,
    OwnerReportsModule,
    CustomersModule,
    LeadsModule,
    WebsiteModule,
    QuotesModule,
    InventoryModule,
    DispatchModule,
    TransportModule,
    DashboardsModule,
    DocumentsModule,
    ImportsModule,
    SearchModule,
    SystemModule,
    ProcurementModule,
    WarehouseModule,
    AccountsModule,
    OperationsModule,
    NotificationsModule,
    AuditModule,
    IntentsModule,
    ReceivablesModule,
    ReportingModule,
    FollowUpsModule,
    FulfilmentModule,
    BillingPartiesModule,
    ReasonsModule,
    CounterSaleModule,
    SupplierReturnsModule,
  ],
  controllers: [HealthController],
})
export class AppModule {}
