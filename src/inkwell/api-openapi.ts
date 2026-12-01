import { oauthAuthorizePath, oauthRevokePath, oauthScopeLabels, oauthTokenPath } from './oauth'

const oauthError = {
  description: 'OAuth request refused.',
  content: { 'application/json': { schema: {
    type: 'object', required: ['error'], properties: {
      error: { type: 'string' }, error_description: { type: 'string' },
    },
  } } },
}
const oauthForm = (schema: object) => ({ required: true, content: { 'application/x-www-form-urlencoded': { schema } } })
const query = (name: string, schema: object, description?: string) =>
  ({ name, in: 'query', required: true, schema, ...(description ? { description } : {}) })
const string = { type: 'string' }

/** API-001: public OAuth and envelope doors. See docs/api.md for member-only administration. */
export const apiOpenApi = {
  "openapi": "3.1.0",
  "info": {
    "title": "Inkwell envelope API",
    "version": "0.1.0",
    "description": "Scoped live and test keys and OAuth authorization-code grants with S256 PKCE authorize envelope and template operations. OAuth grants use live data and are limited to the consenting member’s current access and the installation’s API sending policy."
  },
  "servers": [
    {
      "url": "/"
    }
  ],
  "paths": {
    [oauthAuthorizePath]: {
      get: {
        operationId: 'authorizeApp',
        description: 'Open this URL in the member’s browser. Inkwell signs the member in and asks for consent. The registered callback receives a single-use code or access_denied, with the original state. Compare state with the initiating request before exchanging a code.',
        security: [],
        parameters: [
          query('response_type', { ...string, const: 'code' }),
          query('client_id', string, 'The public ID from Settings → Connected apps.'),
          query('redirect_uri', { ...string, format: 'uri' }, 'Match the registered HTTPS or loopback HTTP callback exactly.'),
          query('code_challenge', { ...string, pattern: '^[A-Za-z0-9_-]{43}$' }, 'Base64url-encoded SHA-256 of the verifier, without padding.'),
          query('code_challenge_method', { ...string, const: 'S256' }),
          query('scope', string, 'Space-separated scopes allowed by the app registration.'),
          query('state', { ...string, minLength: 1, maxLength: 256, pattern: '^[A-Za-z0-9._~-]+$' }, 'An opaque value generated and verified by the client for each new consent request.'),
        ],
        responses: {
          '200': { description: 'Member consent screen.', content: { 'text/html': { schema: string } } },
          '303': { description: 'Sign-in redirect when a member session is needed.' },
          '400': { description: 'Invalid request or unregistered callback. Inkwell displays the error locally.' },
          '403': { description: 'The member cannot authorize apps.' },
        },
      },
    },
    [oauthTokenPath]: {
      post: {
        operationId: 'exchangeOAuthToken',
        description: 'Exchange a five-minute, single-use code with its original S256 verifier and callback, or rotate a refresh token. Send the registered public client ID. Refresh expires after 30 days of inactivity and keeps the original scopes. Serialize refresh requests, because replay of a rotated refresh token revokes the entire grant.',
        security: [],
        requestBody: oauthForm({
          oneOf: [
            {
              type: 'object',
              required: ['grant_type', 'client_id', 'code', 'code_verifier', 'redirect_uri'],
              properties: {
                grant_type: { ...string, const: 'authorization_code' }, client_id: string, code: string,
                code_verifier: { ...string, pattern: '^[A-Za-z0-9._~-]{43,128}$' },
                redirect_uri: { ...string, format: 'uri' },
              },
            },
            {
              type: 'object', required: ['grant_type', 'client_id', 'refresh_token'],
              properties: {
                grant_type: { ...string, const: 'refresh_token' }, client_id: string, refresh_token: string,
                scope: { ...string, description: 'Omit this field or send the original consented scope set.' },
              },
            },
          ],
        }),
        responses: {
          '200': {
            description: 'One-hour access token and a new rotating refresh token. Keep both private and replace the stored refresh token after each successful refresh.',
            content: { 'application/json': { schema: {
              type: 'object', required: ['access_token', 'token_type', 'expires_in', 'refresh_token', 'scope'],
              properties: {
                access_token: string, token_type: { ...string, const: 'Bearer' },
                expires_in: { type: 'integer', const: 3600 }, refresh_token: string, scope: string,
              },
            } } },
          },
          '400': oauthError,
        },
      },
    },
    [oauthRevokePath]: {
      post: {
        operationId: 'revokeOAuthGrant',
        description: 'Revoke the grant for a client’s access or refresh token, immediately invalidating all its tokens. Members can also disconnect the app in Settings → Connected apps.',
        security: [],
        requestBody: oauthForm({
          type: 'object', required: ['client_id', 'token'],
          properties: { client_id: string, token: string },
        }),
        responses: {
          '200': { description: 'Revoked, already invalid or unknown to this client.' },
          '400': oauthError,
        },
      },
    },
    "/api/v1/openapi.json": {
      "get": {
        "operationId": "describeApi",
        "description": "The envelope API, including OAuth, scopes, autonomous policy gates and rolling rate limits.",
        "security": [],
        "responses": {
          "200": {
            "description": "Successful response",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object"
                }
              }
            }
          },
          "400": {
            "$ref": "#/components/responses/Error400"
          },
          "401": {
            "$ref": "#/components/responses/Error401"
          },
          "403": {
            "$ref": "#/components/responses/Error403"
          },
          "404": {
            "$ref": "#/components/responses/Error404"
          },
          "409": {
            "$ref": "#/components/responses/Error409"
          }
        }
      }
    },
    "/api/v1/envelopes": {
      "get": {
        "operationId": "listEnvelopes",
        "description": "Requires envelopes:read. Results are limited by the bound member’s live record access. Uses the same query filters as the workspace dashboard.",
        "security": [
          {
            "ApiKey": []
          },
          {
            "OAuth": ["envelopes:read"]
          }
        ],
        "responses": {
          "200": {
            "description": "Successful response",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "properties": {
                    "envelopes": {
                      "type": "array",
                      "items": {
                        "$ref": "#/components/schemas/Envelope"
                      }
                    },
                    "total": {
                      "type": "integer"
                    },
                    "next": {
                      "type": [
                        "string",
                        "null"
                      ]
                    },
                    "counts": {
                      "type": "object"
                    }
                  },
                  "required": []
                }
              }
            }
          },
          "400": {
            "$ref": "#/components/responses/Error400"
          },
          "401": {
            "$ref": "#/components/responses/Error401"
          },
          "403": {
            "$ref": "#/components/responses/Error403"
          },
          "404": {
            "$ref": "#/components/responses/Error404"
          },
          "409": {
            "$ref": "#/components/responses/Error409"
          }
        },
        "parameters": [
          {
            "name": "q",
            "in": "query",
            "schema": {
              "type": "string"
            }
          },
          {
            "name": "status",
            "in": "query",
            "schema": {
              "type": "string"
            }
          },
          {
            "name": "sender",
            "in": "query",
            "schema": {
              "type": "string"
            }
          },
          {
            "name": "from",
            "in": "query",
            "schema": {
              "type": "string"
            }
          },
          {
            "name": "to",
            "in": "query",
            "schema": {
              "type": "string"
            }
          },
          {
            "name": "template",
            "in": "query",
            "schema": {
              "type": "string"
            }
          },
          {
            "name": "cursor",
            "in": "query",
            "schema": {
              "type": "string"
            }
          },
          {
            "name": "limit",
            "in": "query",
            "schema": {
              "type": "integer",
              "minimum": 1,
              "maximum": 100
            }
          },
          {
            "name": "folder",
            "in": "query",
            "description": "Exact folder ID; current record access still applies.",
            "schema": {
              "type": "string"
            }
          },
          {
            "name": "customField",
            "in": "query",
            "description": "Custom field name, matched without regard to case.",
            "schema": {
              "type": "string"
            }
          },
          {
            "name": "customValue",
            "in": "query",
            "description": "Exact custom field value, matched without regard to case. Use with customField; omission matches any value.",
            "schema": {
              "type": "string"
            }
          },
          {
            "name": "tag",
            "in": "query",
            "description": "Exact tag, matched without regard to case.",
            "schema": {
              "type": "string"
            }
          }
        ]
      },
      "post": {
        "operationId": "prepareEnvelope",
        "description": "Drafts require envelopes:prepare and work with API policy off. status=sent requires envelopes:send and an autonomous effective API policy; it creates and releases in one atomic batch (or waits for required internal approval). Off/person/refused policy creates no envelope. Word templates require a separate draft and send so the generated original can be reviewed. commandId retries are scoped to the key or OAuth grant for 24 hours; changed input is refused. Every invitation rechecks live policy, principal, credential and frozen definition. Limits: 600 requests/minute, 60 sends/minute per key or OAuth grant and 3,000 policy sends/hour per account, rolling windows; 429 supplies Retry-After and queues nothing silently. A templateId with one recipient per role and optional prefill uses the template’s frozen content, fields, settings and approval rule. Its current use access and definition are fenced at creation. An API source allowlist applies even when content came from a template.",
        "security": [
          {
            "ApiKey": []
          },
          {
            "OAuth": ["envelopes:prepare"]
          },
          {
            "OAuth": ["envelopes:send"]
          }
        ],
        "responses": {
          "200": {
            "description": "Successful response",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "properties": {
                    "result": {
                      "type": "object",
                      "properties": {
                        "id": {
                          "type": "string"
                        }
                      },
                      "required": [
                        "id"
                      ]
                    }
                  },
                  "required": []
                }
              }
            }
          },
          "400": {
            "$ref": "#/components/responses/Error400"
          },
          "401": {
            "$ref": "#/components/responses/Error401"
          },
          "403": {
            "$ref": "#/components/responses/Error403"
          },
          "404": {
            "$ref": "#/components/responses/Error404"
          },
          "409": {
            "$ref": "#/components/responses/Error409"
          }
        },
        "requestBody": {
          "required": true,
          "content": {
            "application/json": {
              "schema": {
                "$ref": "#/components/schemas/Preparation"
              }
            }
          }
        }
      }
    },
    "/api/v1/envelopes/{id}": {
      "get": {
        "operationId": "readEnvelope",
        "description": "Requires envelopes:read and the bound member’s current record access.",
        "security": [
          {
            "ApiKey": []
          },
          {
            "OAuth": ["envelopes:read"]
          }
        ],
        "responses": {
          "200": {
            "description": "Successful response",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "properties": {
                    "envelope": {
                      "$ref": "#/components/schemas/Envelope"
                    }
                  },
                  "required": []
                }
              }
            }
          },
          "400": {
            "$ref": "#/components/responses/Error400"
          },
          "401": {
            "$ref": "#/components/responses/Error401"
          },
          "403": {
            "$ref": "#/components/responses/Error403"
          },
          "404": {
            "$ref": "#/components/responses/Error404"
          },
          "409": {
            "$ref": "#/components/responses/Error409"
          }
        },
        "parameters": [
          {
            "name": "id",
            "in": "path",
            "required": true,
            "schema": {
              "type": "string"
            }
          }
        ]
      }
    },
    "/api/v1/envelopes/{id}/artifacts/{kind}": {
      "get": {
        "operationId": "downloadArtifact",
        "description": "Requires artifacts:read and the bound member’s current record access. Does not require envelopes:read.",
        "security": [
          {
            "ApiKey": []
          },
          {
            "OAuth": ["artifacts:read"]
          }
        ],
        "responses": {
          "200": {
            "description": "The requested existing artifact; unavailable artifacts return 404.",
            "content": {
              "application/pdf": {
                "schema": {
                  "type": "string",
                  "format": "binary"
                }
              },
              "application/json": {
                "schema": {
                  "type": "object"
                }
              }
            }
          },
          "400": {
            "$ref": "#/components/responses/Error400"
          },
          "401": {
            "$ref": "#/components/responses/Error401"
          },
          "403": {
            "$ref": "#/components/responses/Error403"
          },
          "404": {
            "$ref": "#/components/responses/Error404"
          },
          "409": {
            "$ref": "#/components/responses/Error409"
          }
        },
        "parameters": [
          {
            "name": "id",
            "in": "path",
            "required": true,
            "schema": {
              "type": "string"
            }
          },
          {
            "name": "kind",
            "in": "path",
            "required": true,
            "schema": {
              "type": "string",
              "description": "original, signed, certificate, audit, handoff, paper-<recipient-index>, or supplement-<supplement-id>"
            }
          }
        ]
      }
    },
    "/api/v1/templates": {
      "get": {
        "operationId": "listTemplates",
        "description": "Requires templates:read. Lists only templates available to the bound member.",
        "security": [
          {
            "ApiKey": []
          },
          {
            "OAuth": ["templates:read"]
          }
        ],
        "responses": {
          "200": {
            "description": "Successful response",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object"
                }
              }
            }
          },
          "400": {
            "$ref": "#/components/responses/Error400"
          },
          "401": {
            "$ref": "#/components/responses/Error401"
          },
          "403": {
            "$ref": "#/components/responses/Error403"
          },
          "404": {
            "$ref": "#/components/responses/Error404"
          },
          "409": {
            "$ref": "#/components/responses/Error409"
          }
        },
        "parameters": [
          {
            "name": "q",
            "in": "query",
            "schema": {
              "type": "string"
            }
          },
          {
            "name": "folder",
            "in": "query",
            "schema": {
              "type": "string"
            }
          }
        ]
      }
    },
    "/api/v1/envelopes/{id}/send": {
      "post": {
        "operationId": "sendEnvelope",
        "security": [
          {
            "ApiKey": []
          },
          {
            "OAuth": ["envelopes:send"]
          }
        ],
        "parameters": [
          {
            "name": "id",
            "in": "path",
            "required": true,
            "schema": {
              "type": "string"
            }
          }
        ],
        "description": "Requires envelopes:send and current edit access. An autonomous API policy authorizes the fixed prepared draft; optional sendAt uses the existing US-zone schedule shape. Policy/credential loss holds a deferred send. A signed-in editor can freshly confirm a held draft under their personal ad hoc/template policy.",
        "responses": {
          "200": {
            "description": "Successful response",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "properties": {
                    "result": {
                      "type": "object",
                      "properties": {
                        "id": {
                          "type": "string"
                        }
                      },
                      "required": [
                        "id"
                      ]
                    }
                  },
                  "required": []
                }
              }
            }
          },
          "400": {
            "$ref": "#/components/responses/Error400"
          },
          "401": {
            "$ref": "#/components/responses/Error401"
          },
          "403": {
            "$ref": "#/components/responses/Error403"
          },
          "404": {
            "$ref": "#/components/responses/Error404"
          },
          "409": {
            "$ref": "#/components/responses/Error409"
          },
          "429": {
            "description": "Rolling key/account quota reached. No silent queue.",
            "headers": {
              "Retry-After": {
                "schema": {
                  "type": "integer",
                  "minimum": 1
                },
                "description": "Seconds until admission may be retried."
              }
            }
          }
        },
        "requestBody": {
          "required": true,
          "content": {
            "application/json": {
              "schema": {
                "type": "object",
                "required": [
                  "commandId"
                ],
                "properties": {
                  "commandId": {
                    "type": "string"
                  },
                  "sendAt": {
                    "type": "object",
                    "properties": {
                      "at": {
                        "type": "string"
                      },
                      "timeZone": {
                        "type": "string"
                      }
                    }
                  }
                }
              }
            }
          }
        }
      }
    },
    "/api/v1/envelopes/{id}/void": {
      "post": {
        "operationId": "voidEnvelope",
        "security": [
          {
            "ApiKey": []
          },
          {
            "OAuth": ["envelopes:manage"]
          }
        ],
        "parameters": [
          {
            "name": "id",
            "in": "path",
            "required": true,
            "schema": {
              "type": "string"
            }
          }
        ],
        "description": "Requires envelopes:manage and current edit access; a reason is required. Other scopes never imply manage. A voided request cannot be replayed into another void or another send.",
        "responses": {
          "200": {
            "description": "Successful response",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "properties": {
                    "result": {
                      "type": "object",
                      "properties": {
                        "id": {
                          "type": "string"
                        }
                      },
                      "required": [
                        "id"
                      ]
                    }
                  },
                  "required": []
                }
              }
            }
          },
          "400": {
            "$ref": "#/components/responses/Error400"
          },
          "401": {
            "$ref": "#/components/responses/Error401"
          },
          "403": {
            "$ref": "#/components/responses/Error403"
          },
          "404": {
            "$ref": "#/components/responses/Error404"
          },
          "409": {
            "$ref": "#/components/responses/Error409"
          },
          "429": {
            "description": "Rolling key/account quota reached. No silent queue.",
            "headers": {
              "Retry-After": {
                "schema": {
                  "type": "integer",
                  "minimum": 1
                },
                "description": "Seconds until admission may be retried."
              }
            }
          }
        },
        "requestBody": {
          "required": true,
          "content": {
            "application/json": {
              "schema": {
                "type": "object",
                "required": [
                  "commandId",
                  "reason"
                ],
                "properties": {
                  "commandId": {
                    "type": "string"
                  },
                  "reason": {
                    "type": "string"
                  }
                }
              }
            }
          }
        }
      }
    },
    "/api/v1/envelopes/{id}/correct": {
      "post": {
        "operationId": "correctEnvelope",
        "security": [
          {
            "ApiKey": []
          },
          {
            "OAuth": ["envelopes:manage"]
          }
        ],
        "parameters": [
          {
            "name": "id",
            "in": "path",
            "required": true,
            "schema": {
              "type": "string"
            }
          }
        ],
        "description": "Requires envelopes:manage and current edit access. Corrects only an in-flight request. Omitted values stay unchanged. A supplied signers array keeps every existing place (remove with remove:true) and may append later recipients; signed recipients and their fields stay immutable. Identity/authentication changes revoke the previous link/session and send a new invitation. Every change is audited; document bytes cannot change.",
        "responses": {
          "200": {
            "description": "Successful response",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "properties": {
                    "result": {
                      "type": "object",
                      "properties": {
                        "id": {
                          "type": "string"
                        }
                      },
                      "required": [
                        "id"
                      ]
                    }
                  },
                  "required": []
                }
              }
            }
          },
          "400": {
            "$ref": "#/components/responses/Error400"
          },
          "401": {
            "$ref": "#/components/responses/Error401"
          },
          "403": {
            "$ref": "#/components/responses/Error403"
          },
          "404": {
            "$ref": "#/components/responses/Error404"
          },
          "409": {
            "$ref": "#/components/responses/Error409"
          },
          "429": {
            "description": "Rolling key/account quota reached. No silent queue.",
            "headers": {
              "Retry-After": {
                "schema": {
                  "type": "integer",
                  "minimum": 1
                },
                "description": "Seconds until admission may be retried."
              }
            }
          }
        },
        "requestBody": {
          "required": true,
          "content": {
            "application/json": {
              "schema": {
                "type": "object",
                "required": [
                  "commandId"
                ],
                "properties": {
                  "commandId": {
                    "type": "string"
                  },
                  "signers": {
                    "type": "array",
                    "minItems": 1,
                    "maxItems": 100,
                    "items": {
                      "type": "object",
                      "properties": {
                        "name": {
                          "type": "string"
                        },
                        "email": {
                          "type": "string",
                          "format": "email"
                        },
                        "order": {
                          "type": "integer",
                          "minimum": 1,
                          "maximum": 100
                        },
                        "remove": {
                          "type": "boolean"
                        }
                      },
                      "required": [
                        "name",
                        "email"
                      ]
                    }
                  },
                  "fields": {
                    "type": "array",
                    "items": {
                      "$ref": "#/components/schemas/Field"
                    }
                  },
                  "subject": {
                    "type": "string",
                    "maxLength": 200
                  },
                  "message": {
                    "type": "string",
                    "maxLength": 2000
                  },
                  "expiresAt": {
                    "type": "string",
                    "format": "date-time"
                  }
                }
              }
            }
          }
        }
      }
    },
    "/api/v1/envelopes/{id}/resend": {
      "post": {
        "operationId": "resendInvitation",
        "security": [
          {
            "ApiKey": []
          },
          {
            "OAuth": ["envelopes:manage"]
          }
        ],
        "parameters": [
          {
            "name": "id",
            "in": "path",
            "required": true,
            "schema": {
              "type": "string"
            }
          }
        ],
        "description": "Requires envelopes:manage and current edit access. Resends only a current unsigned invitation; bounced, in-person and paper-pending recipients are refused. Keeps the existing link unless newLink=true or it cannot be reopened. A new link revokes the old link/code/session. Each message has its own delivery outcome. A repeated commandId returns its receipt without sending another invitation.",
        "responses": {
          "200": {
            "description": "Successful response",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "properties": {
                    "result": {
                      "type": "object",
                      "properties": {
                        "id": {
                          "type": "string"
                        }
                      },
                      "required": [
                        "id"
                      ]
                    }
                  },
                  "required": []
                }
              }
            }
          },
          "400": {
            "$ref": "#/components/responses/Error400"
          },
          "401": {
            "$ref": "#/components/responses/Error401"
          },
          "403": {
            "$ref": "#/components/responses/Error403"
          },
          "404": {
            "$ref": "#/components/responses/Error404"
          },
          "409": {
            "$ref": "#/components/responses/Error409"
          },
          "429": {
            "description": "Rolling key/account quota reached. No silent queue.",
            "headers": {
              "Retry-After": {
                "schema": {
                  "type": "integer",
                  "minimum": 1
                },
                "description": "Seconds until admission may be retried."
              }
            }
          }
        },
        "requestBody": {
          "required": true,
          "content": {
            "application/json": {
              "schema": {
                "type": "object",
                "required": [
                  "commandId",
                  "signer"
                ],
                "properties": {
                  "commandId": {
                    "type": "string"
                  },
                  "signer": {
                    "type": "integer",
                    "minimum": 0,
                    "description": "Zero-based current recipient place."
                  },
                  "newLink": {
                    "type": "boolean",
                    "default": false
                  },
                  "channel": {
                    "type": "string",
                    "enum": [
                      "email",
                      "sms"
                    ],
                    "default": "email"
                  }
                }
              }
            }
          }
        }
      }
    }
  },
  "components": {
    "securitySchemes": {
      "OAuth": {
        type: 'oauth2',
        description: 'Public clients use S256 PKCE. An owner or admin registers each app’s callback and allowed scopes in Connected apps. Use an access token in the Bearer header.',
        flows: {
          authorizationCode: {
            authorizationUrl: oauthAuthorizePath,
            tokenUrl: oauthTokenPath,
            refreshUrl: oauthTokenPath,
            scopes: oauthScopeLabels,
          },
        },
      },
      "ApiKey": {
        "type": "http",
        "scheme": "bearer",
        "bearerFormat": "iwk_live_<key-id>_<256-bit-secret>"
      }
    },
    "schemas": {
      "Error": {
        "type": "object",
        "properties": {
          "error": {
            "type": "string"
          },
          "code": {
            "type": "string"
          }
        },
        "required": [
          "error"
        ]
      },
      "Key": {
        "type": "object",
        "properties": {
          "id": {
            "type": "string"
          },
          "name": {
            "type": "string"
          },
          "memberId": {
            "type": "string"
          },
          "prefix": {
            "type": "string"
          },
          "lastFour": {
            "type": "string"
          },
          "createdBy": {
            "type": "string"
          },
          "memberVersion": {
            "type": "integer"
          },
          "memberRole": {
            "type": "string",
            "enum": [
              "owner",
              "admin",
              "sender"
            ]
          },
          "scopes": {
            "type": "array",
            "items": {
              "type": "string",
              "enum": [
                "envelopes:read",
                "artifacts:read",
                "templates:read",
                "envelopes:prepare",
                "envelopes:send",
                "envelopes:manage"
              ]
            }
          },
          "createdAt": {
            "type": "string",
            "format": "date-time"
          },
          "expiresAt": {
            "type": "string",
            "format": "date-time"
          },
          "revokedAt": {
            "type": [
              "string",
              "null"
            ]
          },
          "suspendedAt": {
            "type": [
              "string",
              "null"
            ]
          },
          "rotatedTo": {
            "type": [
              "string",
              "null"
            ]
          },
          "version": {
            "type": "integer"
          }
        },
        "required": []
      },
      "Envelope": {
        "type": "object",
        "description": "The current envelope record, including fingerprints, recipients, fields and audit events.",
        "properties": {
          "customFields": {
            "type": "array",
            "maxItems": 20,
            "items": {
              "$ref": "#/components/schemas/CustomEnvelopeField"
            },
            "description": "Required values must be nonblank. Omission inherits template defaults; supplied entries must retain every required template field."
          },
          "tags": {
            "type": "array",
            "maxItems": 10,
            "items": {
              "type": "string",
              "maxLength": 40
            },
            "description": "Omission inherits template tags."
          },
          "folderId": {
            "type": "string",
            "description": "Assigned through the member folder controls; it does not confer authority by itself."
          }
        }
      },
      "Preparation": {
        "type": "object",
        "properties": {
          "commandId": {
            "type": "string"
          },
          "status": {
            "type": "string",
            "enum": [
              "draft",
              "sent"
            ]
          },
          "title": {
            "type": "string"
          },
          "filename": {
            "type": "string",
            "description": "PDF filename"
          },
          "pdfBase64": {
            "type": "string",
            "description": "Base64 original PDF, at most 2 MiB decoded"
          },
          "signers": {
            "type": "array",
            "minItems": 1,
            "maxItems": 100,
            "items": {
              "type": "object",
              "properties": {
                "name": {
                  "type": "string"
                },
                "email": {
                  "type": "string",
                  "format": "email"
                },
                "order": {
                  "type": "integer",
                  "minimum": 1,
                  "maximum": 100
                }
              },
              "required": [
                "name",
                "email"
              ]
            },
            "description": "At most 100 recipients in total, including completed-copy recipients and reserved witness places."
          },
          "fields": {
            "type": "array",
            "items": {
              "$ref": "#/components/schemas/Field"
            }
          },
          "freeForm": {
            "type": "boolean"
          },
          "templateId": {
            "type": "string",
            "description": "Use one visible template instead of a file definition. Word templates render their DOCX into a pinned PDF draft."
          },
          "merge": {
            "type": "object",
            "description": "Values for a Word template. Provide text or scalar values, boolean section flags, and arrays of line items. Prepare as a draft, review its original PDF, then send the draft."
          },
          "recipients": {
            "type": "array",
            "minItems": 1,
            "items": {
              "type": "object",
              "properties": {
                "name": {
                  "type": "string"
                },
                "email": {
                  "type": "string",
                  "format": "email"
                },
                "phone": {
                  "type": "string"
                },
                "accessCode": {
                  "type": "string"
                }
              }
            }
          },
          "prefill": {
            "type": "object",
            "additionalProperties": {
              "type": "object",
              "required": [
                "value",
                "source"
              ],
              "properties": {
                "value": {
                  "type": "string"
                },
                "source": {
                  "type": "string",
                  "description": "Caller-reported provenance, not provider-verified."
                },
                "readOnly": {
                  "type": "boolean"
                }
              }
            }
          },
          "expiresAt": {
            "type": "string",
            "format": "date-time"
          },
          "sendAt": {
            "type": "object",
            "required": [
              "at",
              "timeZone"
            ],
            "properties": {
              "at": {
                "type": "string",
                "description": "YYYY-MM-DDTHH:MM wall time"
              },
              "timeZone": {
                "type": "string"
              }
            }
          },
          "customFields": {
            "type": "array",
            "maxItems": 20,
            "items": {
              "$ref": "#/components/schemas/CustomEnvelopeField"
            },
            "description": "Required values must be nonblank. Omission inherits template defaults; supplied entries must retain every required template field."
          },
          "tags": {
            "type": "array",
            "maxItems": 10,
            "items": {
              "type": "string",
              "maxLength": 40
            },
            "description": "Omission inherits template tags."
          }
        },
        "required": [
          "commandId"
        ],
        "anyOf": [
          {
            "required": [
              "templateId",
              "recipients"
            ]
          },
          {
            "required": [
              "title",
              "filename",
              "pdfBase64",
              "signers"
            ]
          }
        ]
      },
      "Field": {
        "type": "object",
        "properties": {
          "id": {
            "type": "string"
          },
          "label": {
            "type": "string"
          },
          "type": {
            "type": "string",
            "enum": [
              "signature",
              "initials",
              "date_signed",
              "full_name",
              "email",
              "company",
              "title",
              "text",
              "date",
              "checkbox",
              "number",
              "radio",
              "dropdown",
              "checkbox_group",
              "note",
              "stamp"
            ]
          },
          "signer": {
            "type": "integer",
            "minimum": 0
          },
          "page": {
            "type": "integer",
            "minimum": 0
          },
          "x": {
            "type": "number",
            "minimum": 0,
            "maximum": 1
          },
          "y": {
            "type": "number",
            "minimum": 0,
            "maximum": 1
          },
          "width": {
            "type": "number",
            "minimum": 0,
            "maximum": 1
          },
          "height": {
            "type": "number",
            "minimum": 0,
            "maximum": 1
          }
        },
        "required": [
          "id",
          "label",
          "type",
          "signer",
          "page",
          "x",
          "y",
          "width",
          "height"
        ]
      },
      "CustomEnvelopeField": {
        "type": "object",
        "description": "Envelope metadata, separate from signer fields. Required template definitions cannot be removed or made optional when preparing an envelope.",
        "properties": {
          "name": {
            "type": "string",
            "maxLength": 80
          },
          "value": {
            "type": "string",
            "maxLength": 500
          },
          "required": {
            "type": "boolean",
            "default": false
          }
        },
        "required": [
          "name"
        ]
      }
    },
    "responses": {
      "Error400": {
        "description": "Invalid input or unavailable scope",
        "content": {
          "application/json": {
            "schema": {
              "$ref": "#/components/schemas/Error"
            }
          }
        }
      },
      "Error401": {
        "description": "Missing, expired, revoked or suspended credential",
        "content": {
          "application/json": {
            "schema": {
              "$ref": "#/components/schemas/Error"
            }
          }
        }
      },
      "Error403": {
        "description": "Scope, member access or fresh-session requirement refused",
        "content": {
          "application/json": {
            "schema": {
              "$ref": "#/components/schemas/Error"
            }
          }
        }
      },
      "Error404": {
        "description": "Record not found",
        "content": {
          "application/json": {
            "schema": {
              "$ref": "#/components/schemas/Error"
            }
          }
        }
      },
      "Error409": {
        "description": "Stale command, changed record or unavailable feature",
        "content": {
          "application/json": {
            "schema": {
              "$ref": "#/components/schemas/Error"
            }
          }
        }
      }
    }
  }
} as const
