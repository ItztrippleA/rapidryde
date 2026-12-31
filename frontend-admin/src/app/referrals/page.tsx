import { SectionGate } from "@/components/access/Gate";
import { ReferralsView } from "@/views/ReferralsView";

export default function Page() {
  return (
    <SectionGate section="referrals">
      <ReferralsView />
    </SectionGate>
  );
}
