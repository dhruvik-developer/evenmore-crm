import PageHeader from '../../../components/ui/PageHeader';
import LeadStagesManager from './LeadStagesManager';

export default function CRMSystemSetupPage() {
  return (
    <div className="space-y-4">
      <PageHeader
        title="CRM System Setup"
        subtitle="Manage the Lead Stages for your business process."
        breadcrumb={[
          { label: 'Dashboard', path: '/dashboard' },
          { label: 'CRM', path: '/crm/leads' },
          { label: 'CRM System Setup' }
        ]}
      />
      <LeadStagesManager />
    </div>
  );
}
