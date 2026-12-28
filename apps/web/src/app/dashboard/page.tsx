'use client';

import { useEffect, useState } from 'react';
import dynamic from 'next/dynamic';

function Waiting() {
  return (
    <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-4">
      {Array.from({ length: 4 }).map((_, i) => (
        <div key={i} className="h-32 animate-pulse rounded-r5 border border-[#e4e4e7] bg-white" />
      ))}
    </div>
  );
}

// Each person sees one home screen, so only that one is downloaded.
const OwnerDashboard = dynamic(() => import('@/components/dashboard/owner-dashboard').then((m) => m.OwnerDashboard), { loading: Waiting });
const AdminDashboard = dynamic(() => import('@/components/dashboard/admin-dashboard').then((m) => m.AdminDashboard), { loading: Waiting });
const SalesManagerDashboard = dynamic(() => import('@/components/dashboard/sales-manager-dashboard').then((m) => m.SalesManagerDashboard), { loading: Waiting });
const SalesRepDashboard = dynamic(() => import('@/components/dashboard/sales-rep-dashboard').then((m) => m.SalesRepDashboard), { loading: Waiting });
const InventoryManagerDashboard = dynamic(() => import('@/components/dashboard/inventory-manager-dashboard').then((m) => m.InventoryManagerDashboard), { loading: Waiting });
const DispatchOpsDashboard = dynamic(() => import('@/components/dashboard/dispatch-ops-dashboard').then((m) => m.DispatchOpsDashboard), { loading: Waiting });
const OfficeStaffDashboard = dynamic(() => import('@/components/dashboard/office-staff-dashboard').then((m) => m.OfficeStaffDashboard), { loading: Waiting });

/**
 * /dashboard — role-aware command center.
 *
 * Every authenticated user lands here. We read the role (with an admin
 * "preview as" override) from localStorage and render a purpose-built
 * dashboard component. Each dashboard fetches its own focused GraphQL
 * query; there is no shared mega-query.
 *
 * Admin and Owner share the same command center because the data they care
 * about is identical at the executive level. (The role-switcher in the
 * topbar lets admins preview any other role's dashboard live.)
 */
export default function DashboardRouter() {
  const [user, setUser] = useState<any>(null);
  const [effectiveRole, setEffectiveRole] = useState<string>('owner');
  const [ready, setReady] = useState(false);

  useEffect(() => {
    try {
      const stored = JSON.parse(localStorage.getItem('user') || 'null');
      const override = localStorage.getItem('role_override');
      setUser(stored);
      setEffectiveRole(stored?.role === 'admin' && override ? override : stored?.role || 'owner');
    } catch {
      setEffectiveRole('owner');
    } finally {
      setReady(true);
    }
  }, []);

  if (!ready || !user) {
    return <Waiting />;
  }

  // Common props passed into every dashboard.
  const props = { effectiveRole, user };

  switch (effectiveRole) {
    case 'admin':
      // Admin always sees the admin-specific command center (system health,
      // user activity, integrity flags). To preview another role, the
      // role-switcher in the topbar sets a different `role_override` —
      // which makes `effectiveRole` land on that role's case instead.
      return <AdminDashboard {...props} />;
    case 'owner':
      return <OwnerDashboard {...props} />;
    case 'sales_manager':
      return <SalesManagerDashboard {...props} />;
    case 'sales':
      return <SalesRepDashboard {...props} />;
    case 'inventory_manager':
      return <InventoryManagerDashboard {...props} />;
    case 'dispatch_ops':
      return <DispatchOpsDashboard {...props} />;
    case 'office_staff':
      return <OfficeStaffDashboard {...props} />;
    default:
      return <OwnerDashboard {...props} />;
  }
}
