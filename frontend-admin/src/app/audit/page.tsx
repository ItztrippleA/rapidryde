import { SectionGate } from "@/components/access/Gate";
import { AuditView } from "@/views/AuditView";

export default function Page() {
  return (
    <SectionGate section="audit">
      <AuditView />
    </SectionGate>
  );
}
