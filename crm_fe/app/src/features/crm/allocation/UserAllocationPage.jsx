import React from 'react';
import PageHeader from '../../../components/ui/PageHeader';
import UserLocationTracking from './UserLocationTracking';

export default function UserAllocationPage() {
  return (
    <div className="space-y-4">
      <PageHeader
        title="User Tracking"
        subtitle="Live GPS location tracking, daily routes, and field activity"
      />
      <UserLocationTracking />
    </div>
  );
}
