// "What sends the picture?" on the office's camera forms (adding a camera, and its details). The
// camera's page then shows the setup steps for it: a Spiideo camera gets the Spiideo setup.
import { Field, Select } from '@/components/ui/Field';
import { CAMERA_SOURCES, SOURCE_LABEL } from '@/lib/video/sources';

export function CameraSourceField({ id, value, hint, className }: { id: string; value?: string | null; hint?: string; className?: string }) {
  return (
    <Field label="What sends the picture?" htmlFor={id} hint={hint} className={className}>
      <Select id={id} name="source" defaultValue={value ?? ''}>
        <option value="">Not decided yet</option>
        {CAMERA_SOURCES.map(s => <option key={s} value={s}>{SOURCE_LABEL[s]}</option>)}
      </Select>
    </Field>
  );
}
