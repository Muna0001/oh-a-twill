import { useLocalSearchParams } from 'expo-router';

import { ProjectSetupScreen } from '@/features/projects';

/** /project/new?stitch=<id>&warps=<n> (warps optional: the count chosen on the stitch page) */
export default function NewProjectRoute() {
  const { stitch, warps } = useLocalSearchParams<{ stitch?: string; warps?: string }>();
  return <ProjectSetupScreen stitchId={stitch} initialWarps={warps} />;
}
