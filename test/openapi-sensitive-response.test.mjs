import test from "node:test";
import assert from "node:assert/strict";
import { isHighRisk } from "../dist/openapi/master-tool-catalog.js";

const sensitiveDocument = {
  openapi: "3.1.0",
  info: {},
  paths: {},
  components: {
    schemas: {
      ResidentialIpConnection: {
        type: "object",
        properties: {
          host: { type: "string" },
          password: { type: "string" }
        }
      },
      ConnectionEnvelope: {
        type: "object",
        properties: {
          data: {
            type: "array",
            items: { $ref: "#/components/schemas/ResidentialIpConnection" }
          }
        }
      }
    },
    responses: {
      ResidentialIpConnections: {
        description: "Connection credentials",
        content: {
          "application/json": {
            schema: { $ref: "#/components/schemas/ConnectionEnvelope" }
          }
        }
      }
    }
  }
};

function getOperation(response) {
  return {
    identity: "GET /api/user/{userId}/entitlements/{entitlementId}/residential-ip",
    path: "/api/user/{userId}/entitlements/{entitlementId}/residential-ip",
    method: "get",
    operationId: "getResidentialIpConnections",
    summary: "查询用户静态住宅 IP 连接信息",
    operation: { responses: { "200": response } }
  };
}

test("marks response schemas containing password fields as high risk", () => {
  const response = sensitiveDocument.components.responses.ResidentialIpConnections;
  assert.equal(isHighRisk(getOperation(response), sensitiveDocument), true);
});

test("marks nested writeOnly credential fields as high risk", () => {
  const document = {
    openapi: "3.1.0",
    info: {},
    paths: {},
    components: {
      schemas: {
        SecretResult: {
          type: "object",
          properties: { accessValue: { type: "string", writeOnly: true } }
        }
      }
    }
  };
  const response = {
    description: "Secret result",
    content: {
      "application/json": {
        schema: { $ref: "#/components/schemas/SecretResult" }
      }
    }
  };
  assert.equal(isHighRisk(getOperation(response), document), true);
});

test("keeps ordinary read-only responses low risk", () => {
  const document = { openapi: "3.1.0", info: {}, paths: {}, components: {
    schemas: {
      UserSummary: {
        type: "object",
        properties: { username: { type: "string" }, status: { type: "string" } }
      }
    }
  } };
  const response = {
    description: "Summary",
    content: {
      "application/json": {
        schema: { $ref: "#/components/schemas/UserSummary" }
      }
    }
  };
  assert.equal(isHighRisk(getOperation(response), document), false);
});
