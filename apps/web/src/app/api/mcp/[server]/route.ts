import { handleMcp } from "../../../../mcp/gateway";
import { mcpGatewayDeps } from "../../../../services";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const handle = (request: Request) => handleMcp(request, mcpGatewayDeps());

export { handle as DELETE, handle as GET, handle as POST };
