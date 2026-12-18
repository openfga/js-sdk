import nock from "nock";
import { Readable } from "node:stream";
import { afterEach, before, describe, it, mock } from "node:test";

import {
  BatchCheckRequest,
  ClientBatchCheckItem,
  ClientWriteStatus,
  CredentialsMethod,
  FgaApiError,
  FgaApiAuthenticationError,
  FgaRequiredParamError,
  FgaValidationError,
  OpenFgaClient,
  ListUsersResponse,
  ConsistencyPreference,
  ErrorCode,
  ClientWriteRequestOnDuplicateWrites,
  ClientWriteRequestOnMissingDeletes,
} from "../index";
import { baseConfig, defaultConfiguration, getNocks } from "./helpers";
import { expect } from "./helpers/expect";

const nocks = getNocks(nock);

afterEach(() => {
  mock.restoreAll();
});

describe("OpenFGA Client", () => {

  describe("Using the OpenFGA Client", () => {
    let fgaClient: OpenFgaClient;

    before(() => {
      fgaClient = new OpenFgaClient({ ...baseConfig, credentials: { method: CredentialsMethod.None } });
    });

    describe("Configuration", () => {
      it("should throw an error if the storeId is not in a valid format", async () => {
        expect(
          () => new OpenFgaClient({ ...baseConfig, storeId: "abcsa"! })
        ).toThrow(FgaValidationError);
      });

      it("should throw an error if the authorizationModelId is not in a valid format", () => {
        expect(
          () => new OpenFgaClient({ ...baseConfig, authorizationModelId: "abcsa" })
        ).toThrow(new FgaValidationError("authorizationModelId", "authorizationModelId must be in ULID format"));
      });

      it("should reject a storeId in the options that is not in a valid format", async () => {
        await expect(
          fgaClient.readAuthorizationModels({ storeId: "abcsa" })
        ).rejects.toThrow(new FgaValidationError("storeId", "storeId must be in ULID format"));
      });

      it("should require storeId when calling endpoints that require it", () => {
        const fgaClient = new OpenFgaClient({ ...baseConfig, storeId: undefined!, credentials: undefined! });
        expect(
          fgaClient.readAuthorizationModels()
        ).rejects.toThrow();
      });

      it("should accept the store and model IDs on initialization", async () => {
        const fgaClient = new OpenFgaClient({
          apiUrl: defaultConfiguration.apiUrl,
          storeId: defaultConfiguration.storeId,
          authorizationModelId: defaultConfiguration.authorizationModelId,
        });
        expect(fgaClient.storeId).toBe(defaultConfiguration.storeId);
        expect(fgaClient.authorizationModelId).toBe(defaultConfiguration.authorizationModelId);
      });

      it("should allow updating the storeId after initialization", async () => {
        const fgaClient = new OpenFgaClient({
          apiUrl: defaultConfiguration.apiUrl
        });
        expect(fgaClient.storeId).toBe(undefined);
        fgaClient.storeId = defaultConfiguration.storeId;
        expect(fgaClient.storeId).toBe(defaultConfiguration.storeId);
      });

      it("should allow updating the authorizationModelId after initialization", async () => {
        const fgaClient = new OpenFgaClient({
          apiUrl: defaultConfiguration.apiUrl,
          storeId: defaultConfiguration.storeId,
        });
        expect(fgaClient.authorizationModelId).toBe(undefined);
        fgaClient.authorizationModelId = defaultConfiguration.authorizationModelId;
        expect(fgaClient.authorizationModelId).toBe(defaultConfiguration.authorizationModelId);
      });
    });


    /* Stores */

    describe("ListStores", () => {
      it("should properly call the ListStores API", async () => {
        const store = { id: "some-id", name: "some-name" };
        nocks.listStores(defaultConfiguration.getBasePath(), {
          continuation_token: "",
          stores: [{
            ...store,
            created_at: "2023-11-02T15:27:47.951Z",
            updated_at: "2023-11-02T15:27:47.951Z",
            deleted_at: "2023-11-02T15:27:47.951Z",
          }],
        });

        const response = await fgaClient.listStores();

        expect(response.stores).toHaveLength(1);
        expect(response.stores?.[0]).toMatchObject(store);
      });

      it("should properly call the ListStores API with name filter", async () => {
        const store = { id: "some-id", name: "test-store" };
        nocks.listStores(defaultConfiguration.getBasePath(), {
          continuation_token: "",
          stores: [{
            ...store,
            created_at: "2023-11-02T15:27:47.951Z",
            updated_at: "2023-11-02T15:27:47.951Z",
            deleted_at: "2023-11-02T15:27:47.951Z",
          }],
        }, 200, { name: "test-store" });

        const response = await fgaClient.listStores({ name: "test-store" });

        expect(response.stores).toHaveLength(1);
        expect(response.stores?.[0]).toMatchObject(store);
      });
    });

    describe("CreateStore", () => {
      it("should create a store", async () => {
        const store = { id: "some-id", name: "some-name" };
        nocks.createStore(defaultConfiguration.getBasePath(), {
          ...store,
          created_at: "2023-11-02T15:27:47.951Z",
          updated_at: "2023-11-02T15:27:47.951Z",
        });

        const response = await fgaClient.createStore(store);

        expect(response).toMatchObject(store);
      });
    });

    describe("GetStore", () => {
      it("should properly call the GetStore API", async () => {
        const store = { id: defaultConfiguration.storeId!, name: "some-name" };
        nocks.getStore(store.id, defaultConfiguration.getBasePath(), {
          ...store,
          created_at: "2023-11-02T15:27:47.951Z",
          updated_at: "2023-11-02T15:27:47.951Z",
        });

        const response = await fgaClient.getStore();

        expect(response).toMatchObject(store);
      });



      it("should allow overriding the store ID", async () => {
        const overriddenStoreId = "01HWD53SDGYRXHBXTYA10PF6T4";

        const store = { id: overriddenStoreId, name: "some-name" };
        nocks.getStore(store.id, defaultConfiguration.getBasePath(), {
          ...store,
          created_at: "2023-11-02T15:27:47.951Z",
          updated_at: "2023-11-02T15:27:47.951Z",
        });

        const response = await fgaClient.getStore({ storeId: overriddenStoreId });

        expect(response).toMatchObject(store);
      });
    });

    describe("DeleteStore", () => {
      it("should properly call the DeleteStore API", async () => {
        nocks.deleteStore(defaultConfiguration.storeId!);

        await fgaClient.deleteStore();

      });
    });

    /* Authorization Models */
    describe("ReadAuthorizationModels", () => {
      it("should properly call the ReadAuthorizationModels API", async () => {
        nocks.readAuthorizationModels(defaultConfiguration.storeId!);

        const data = await fgaClient.readAuthorizationModels();

        expect(data).toMatchObject({
          authorization_models: expect.arrayContaining([]),
        });
      });
    });

    describe("WriteAuthorizationModel", () => {
      it("should properly call the WriteAuthorizationModel API", async () => {
        const authorizationModel = {
          schema_version: "1.1",
          type_definitions: [
            { type: "workspace", relations: { admin: { this: {} } } },
          ],
        };
        nocks.writeAuthorizationModel(
          baseConfig.storeId!,
          authorizationModel
        );

        const data = await fgaClient.writeAuthorizationModel(
          authorizationModel
        );

        expect(data).toMatchObject({ id: expect.any(String) });
      });
    });

    describe("ReadAuthorizationModel", () => {
      it("should properly call the ReadAuthorizationModel API", async () => {
        const modelId = "01H0THVNGCSAZ6SAQVTHPH3F0Q";
        nocks.readSingleAuthzModel(defaultConfiguration.storeId!, modelId);

        const data = await fgaClient.readAuthorizationModel({ authorizationModelId: modelId });

        expect(data).toMatchObject({
          authorization_model: {
            id: expect.any(String),
            schema_version: "1.1",
            type_definitions: expect.arrayContaining([]),
          },
        });
      });

      it("should require an authorization model ID", async () => {
        const client = new OpenFgaClient({
          ...baseConfig,
          authorizationModelId: undefined,
          credentials: { method: CredentialsMethod.None },
        });

        await expect(client.readAuthorizationModel()).rejects.toThrow(FgaRequiredParamError);
      });
    });

    describe("ReadLatestAuthorizationModel", () => {
      it("should properly call the ReadLatestAuthorizationModel API", async () => {
        const modelId = "01H0THVNGCSAZ6SAQVTHPH3F0Q";
        nock(defaultConfiguration.getBasePath())
          .get(`/stores/${defaultConfiguration.storeId!}/authorization-models`)
          .query({ page_size: 1 })
          .reply(200, {
            authorization_models: [{ id: modelId, schema_version: "1.1", type_definitions: [] }],
          });

        const data = await fgaClient.readLatestAuthorizationModel();

        expect(data).toMatchObject({
          authorization_model: {
            id: expect.any(String),
            schema_version: "1.1",
            type_definitions: expect.arrayContaining([]),
          },
        });
      });
    });

    describe("CheckValidApiConnection", () => {
      it("should read the given authorization model", async () => {
        const modelId = "01H0THVNGCSAZ6SAQVTHPH3F0Q";
        const scope = nocks.readSingleAuthzModel(defaultConfiguration.storeId!, modelId);

        await fgaClient.checkValidApiConnection({ authorizationModelId: modelId });

        expect(scope.isDone()).toBe(true);
      });

      it("should read the latest authorization model without a model ID", async () => {
        const client = new OpenFgaClient({
          ...baseConfig,
          authorizationModelId: undefined,
          credentials: { method: CredentialsMethod.None },
        });
        const scope = nock(defaultConfiguration.getBasePath())
          .get(`/stores/${defaultConfiguration.storeId!}/authorization-models`)
          .query({ page_size: 1 })
          .reply(200, { authorization_models: [] });

        await client.checkValidApiConnection();

        expect(scope.isDone()).toBe(true);
      });
    });

    /* Relationship Tuples */
    describe("ReadChanges", () => {
      it("should properly call the ReadChanges API", async () => {
        const type = "repo";
        const pageSize = 25;
        const startTime = "2022-01-01T00:00:00Z";
        const continuationToken = "eyJwayI6IkxBVEVTVF9OU0NPTkZJR19hdXRoMHN0b3JlIiwic2siOiIxem1qbXF3MWZLZExTcUoyN01MdTdqTjh0cWgifQ==";

        nocks.readChanges(baseConfig.storeId!, type, pageSize, continuationToken, startTime);

        const response = await fgaClient.readChanges({ type, startTime }, { pageSize, continuationToken });

        expect(response).toMatchObject({ changes: expect.arrayContaining([]) });
      });

      it("should properly call the ReadChanges API with no type", async () => {
        const pageSize = 25;
        const continuationToken = "eyJwayI6IkxBVEVTVF9OU0NPTkZJR19hdXRoMHN0b3JlIiwic2siOiIxem1qbXF3MWZLZExTcUoyN01MdTdqTjh0cWgifQ==";
        const startTime = "2022-01-01T00:00:00Z";

        nocks.readChanges(baseConfig.storeId!, "", pageSize, continuationToken,"");

        const response = await fgaClient.readChanges(undefined, { pageSize, continuationToken });

        expect(response).toMatchObject({ changes: expect.arrayContaining([]) });
      });
    });

    describe("Read", () => {
      it("should properly call the Read API", async () => {
        const tuple = {
          user: "user:81684243-9356-4421-8fbf-a4f8d36aa31b",
          relation: "admin",
          object: "workspace:1",
        };
        nocks.read(baseConfig.storeId!, tuple, undefined, ConsistencyPreference.HigherConsistency);

        const data = await fgaClient.read(tuple, { consistency: ConsistencyPreference.HigherConsistency});

        expect(data).toMatchObject({});
      });
    });

    describe("Write", () => {
      it("should properly call the Write API", async () => {
        const tuple = {
          user: "user:81684243-9356-4421-8fbf-a4f8d36aa31b",
          relation: "admin",
          object: "workspace:1",
        };
        nocks.write(baseConfig.storeId!);

        const data = await fgaClient.write({
          writes: [tuple],
        }, {
          authorizationModelId: "01GXSA8YR785C4FYS3C0RTG7B1",
        });

        expect(data).toMatchObject({});
      });

      it("should properly chunk the calls when called in non-transaction mode", async () => {
        const tuples = [{
          user: "user:81684243-9356-4421-8fbf-a4f8d36aa31b",
          relation: "admin",
          object: "workspace:1",
        }, {
          user: "user:81684243-9356-4421-8fbf-a4f8d36aa31b",
          relation: "admin",
          object: "workspace:2",
        }];
        const scope0 = nocks.write(baseConfig.storeId!).matchHeader("X-OpenFGA-Client-Method", "Write");
        const scope1 = nocks.write(baseConfig.storeId!).matchHeader("X-OpenFGA-Client-Method", "Write");
        const scope2 = nocks.write(baseConfig.storeId!).matchHeader("X-OpenFGA-Client-Method", "Write");
        const modelId = "01GXSA8YR785C4FYS3C0RTG7B1";
        const scope3 = nocks.readSingleAuthzModel(defaultConfiguration.storeId!, modelId);

        expect(scope0.isDone()).toBe(false);
        expect(scope1.isDone()).toBe(false);
        expect(scope2.isDone()).toBe(false);
        const data = await fgaClient.write({
          writes: tuples,
        }, {
          authorizationModelId: modelId,
          transaction: { disable: true },
        });

        expect(scope0.isDone()).toBe(true);
        expect(scope1.isDone()).toBe(true);
        expect(scope2.isDone()).toBe(false);
        expect(scope3.isDone()).toBe(false);
        expect(data).toMatchObject({});

        // NOTE: manually clean pending mocks as we assert on _not_ being matched above.
        nock.cleanAll();
      });

      it("should not fail the request on errors in non-transaction mode", async () => {
        const tuples = [{
          user: "user:81684243-9356-4421-8fbf-a4f8d36aa31b",
          relation: "admin",
          object: "workspace:1",
        }, {
          user: "user:81684243-9356-4421-8fbf-a4f8d36aa31b",
          relation: "admin",
          object: "workspace:2",
        }, {
          user: "user:81684243-9356-4421-8fbf-a4f8d36aa31b",
          relation: "reader",
          object: "workspace:3",
        }];
        const scope0 = nocks.write(baseConfig.storeId!).matchHeader("X-OpenFGA-Client-Method", "Write");
        const scope1 = nocks.write(baseConfig.storeId!).matchHeader("X-OpenFGA-Client-Method", "Write");
        const scope2 = nocks.write(baseConfig.storeId!, defaultConfiguration.getBasePath(), {
          "code": "validation_error",
          "message": "relation &#39;workspace#reader&#39; not found"
        }, 400).matchHeader("X-OpenFGA-Client-Method", "Write");
        const modelId = "01GXSA8YR785C4FYS3C0RTG7B1";
        const scope3 = nocks.readSingleAuthzModel(defaultConfiguration.storeId!, modelId);

        expect(scope0.isDone()).toBe(false);
        expect(scope1.isDone()).toBe(false);
        expect(scope2.isDone()).toBe(false);
        const data = await fgaClient.write({
          writes: tuples,
        }, {
          authorizationModelId: modelId,
          transaction: { disable: true },
        });

        expect(scope0.isDone()).toBe(true);
        expect(scope1.isDone()).toBe(true);
        expect(scope2.isDone()).toBe(true);
        expect(scope3.isDone()).toBe(false);
        expect(data.writes.length).toBe(3);
        expect(data.deletes.length).toBe(0);
        expect(data.writes.find(tuple => tuple.tuple_key.object === tuples[0].object)?.status).toBe(ClientWriteStatus.SUCCESS);
        expect(data.writes.find(tuple => tuple.tuple_key.object === tuples[1].object)?.status).toBe(ClientWriteStatus.SUCCESS);
        expect(data.writes.find(tuple => tuple.tuple_key.object === tuples[2].object)?.status).toBe(ClientWriteStatus.FAILURE);

        // NOTE: manually clean pending mocks as we assert on _not_ being matched above.
        nock.cleanAll();
      });

      it("should throw an error if auth fails in not transaction mode", async () => {
        const authModelId = "01GXSA8YR785C4FYS3C0RTG7B1";
        const tuples = [{
          user: "user:81684243-9356-4421-8fbf-a4f8d36aa31b",
          relation: "admin",
          object: "workspace:1",
        }];

        const scope0 = nocks.write(baseConfig.storeId!, defaultConfiguration.getBasePath(), {}, 401).matchHeader("X-OpenFGA-Client-Method", "Write");
        const scope1 = nock(defaultConfiguration.getBasePath())
          .get(`/stores/${baseConfig.storeId!}/authorization-models/${authModelId}`)
          .reply(401, {});
        try {
          const tuples = [{
            user: "user:81684243-9356-4421-8fbf-a4f8d36aa31b",
            relation: "admin",
            object: "workspace:1",
          }];
          await fgaClient.write({
            writes: tuples,
          }, {
            authorizationModelId: authModelId,
            transaction: { disable: true },
          });
        } catch (err) {
          expect(err).toBeInstanceOf(FgaApiAuthenticationError);
        } finally {
          expect(scope0.isDone()).toBe(true);
          expect(scope1.isDone()).toBe(false);
        }

        // NOTE: manually clean pending mocks as we assert on _not_ being matched above.
        nock.cleanAll();
      });

      it("should properly call the Write API when providing one empty array", async () => {
        const tuple = {
          user: "user:81684243-9356-4421-8fbf-a4f8d36aa31b",
          relation: "admin",
          object: "workspace:1",
        };
        nocks.write(baseConfig.storeId!);

        const data = await fgaClient.write({
          writes: [tuple],
          deletes: []
        }, {
          authorizationModelId: "01GXSA8YR785C4FYS3C0RTG7B1",
        });

        expect(data.writes.length).toBe(1);
        expect(data.deletes.length).toBe(0);
      });

      describe("with conflict options", () => {
        it("should pass onDuplicateWrites Ignore option to API", async () => {
          const tuple = {
            user: "user:81684243-9356-4421-8fbf-a4f8d36aa31b",
            relation: "admin",
            object: "workspace:1",
          };

          const mockWrite = mock.method(fgaClient.api, "write", async () => ({} as any));

          await fgaClient.write({
            writes: [tuple],
          }, {
            conflict: {
              onDuplicateWrites: ClientWriteRequestOnDuplicateWrites.Ignore,
            }
          });

          expect(mockWrite).toHaveBeenCalledWith(
            baseConfig.storeId,
            expect.objectContaining({
              writes: {
                tuple_keys: [tuple],
                on_duplicate: "ignore",
              },
            }),
            expect.any(Object)
          );

          mockWrite.mock.restore();
        });

        it("should pass onDuplicateWrites Error option to API", async () => {
          const tuple = {
            user: "user:81684243-9356-4421-8fbf-a4f8d36aa31b",
            relation: "admin",
            object: "workspace:1",
          };

          const mockWrite = mock.method(fgaClient.api, "write", async () => ({} as any));

          await fgaClient.write({
            writes: [tuple],
          }, {
            conflict: {
              onDuplicateWrites: ClientWriteRequestOnDuplicateWrites.Error,
            }
          });

          expect(mockWrite).toHaveBeenCalledWith(
            baseConfig.storeId,
            expect.objectContaining({
              writes: {
                tuple_keys: [tuple],
                on_duplicate: "error",
              },
            }),
            expect.any(Object)
          );

          mockWrite.mock.restore();
        });

        it("should pass onMissingDeletes Ignore option to API", async () => {
          const tuple = {
            user: "user:81684243-9356-4421-8fbf-a4f8d36aa31b",
            relation: "admin",
            object: "workspace:1",
          };

          const mockWrite = mock.method(fgaClient.api, "write", async () => ({} as any));

          await fgaClient.write({
            deletes: [tuple],
          }, {
            conflict: {
              onMissingDeletes: ClientWriteRequestOnMissingDeletes.Ignore,
            }
          });

          expect(mockWrite).toHaveBeenCalledWith(
            baseConfig.storeId,
            expect.objectContaining({
              deletes: {
                tuple_keys: [tuple],
                on_missing: "ignore",
              },
            }),
            expect.any(Object)
          );

          mockWrite.mock.restore();
        });

        it("should pass onMissingDeletes Error option to API", async () => {
          const tuple = {
            user: "user:81684243-9356-4421-8fbf-a4f8d36aa31b",
            relation: "admin",
            object: "workspace:1",
          };

          const mockWrite = mock.method(fgaClient.api, "write", async () => ({} as any));

          await fgaClient.write({
            deletes: [tuple],
          }, {
            conflict: {
              onMissingDeletes: ClientWriteRequestOnMissingDeletes.Error,
            }
          });

          expect(mockWrite).toHaveBeenCalledWith(
            baseConfig.storeId,
            expect.objectContaining({
              deletes: {
                tuple_keys: [tuple],
                on_missing: "error",
              },
            }),
            expect.any(Object)
          );

          mockWrite.mock.restore();
        });

        it("should pass both conflict options to API", async () => {
          const writeTuple = {
            user: "user:81684243-9356-4421-8fbf-a4f8d36aa31b",
            relation: "admin",
            object: "workspace:1",
          };
          const deleteTuple = {
            user: "user:81684243-9356-4421-8fbf-a4f8d36aa31b",
            relation: "admin",
            object: "workspace:2",
          };

          const mockWrite = mock.method(fgaClient.api, "write", async () => ({} as any));

          await fgaClient.write({
            writes: [writeTuple],
            deletes: [deleteTuple],
          }, {
            conflict: {
              onDuplicateWrites: ClientWriteRequestOnDuplicateWrites.Ignore,
              onMissingDeletes: ClientWriteRequestOnMissingDeletes.Error,
            }
          });

          expect(mockWrite).toHaveBeenCalledWith(
            baseConfig.storeId,
            expect.objectContaining({
              writes: {
                tuple_keys: [writeTuple],
                on_duplicate: "ignore",
              },
              deletes: {
                tuple_keys: [deleteTuple],
                on_missing: "error",
              },
            }),
            expect.any(Object)
          );

          mockWrite.mock.restore();
        });

        it("should default to error conflict handling when conflict options are not specified", async () => {
          const writeTuple = {
            user: "user:81684243-9356-4421-8fbf-a4f8d36aa31b",
            relation: "admin",
            object: "workspace:1",
          };
          const deleteTuple = {
            user: "user:81684243-9356-4421-8fbf-a4f8d36aa31b",
            relation: "admin",
            object: "workspace:2",
          };

          const mockWrite = mock.method(fgaClient.api, "write", async () => ({} as any));

          await fgaClient.write({
            writes: [writeTuple],
            deletes: [deleteTuple],
          });

          expect(mockWrite).toHaveBeenCalledWith(
            baseConfig.storeId,
            expect.objectContaining({
              writes: {
                tuple_keys: [writeTuple],
                on_duplicate: "error",
              },
              deletes: {
                tuple_keys: [deleteTuple],
                on_missing: "error",
              },
            }),
            expect.any(Object)
          );

          mockWrite.mock.restore();
        });

        describe("matrix tests for writes only", () => {
          const writeTuple = {
            user: "user:81684243-9356-4421-8fbf-a4f8d36aa31b",
            relation: "admin",
            object: "workspace:1",
          };

          it("should handle writes only with onDuplicateWrites Error", async () => {
            const mockWrite = mock.method(fgaClient.api, "write", async () => ({} as any));

            await fgaClient.write({
              writes: [writeTuple],
            }, {
              conflict: {
                onDuplicateWrites: ClientWriteRequestOnDuplicateWrites.Error,
              }
            });

            expect(mockWrite).toHaveBeenCalledWith(
              baseConfig.storeId,
              expect.objectContaining({
                writes: {
                  tuple_keys: [writeTuple],
                  on_duplicate: "error",
                },
              }),
              expect.any(Object)
            );

            mockWrite.mock.restore();
          });

          it("should handle writes only with onDuplicateWrites Ignore", async () => {
            const mockWrite = mock.method(fgaClient.api, "write", async () => ({} as any));

            await fgaClient.write({
              writes: [writeTuple],
            }, {
              conflict: {
                onDuplicateWrites: ClientWriteRequestOnDuplicateWrites.Ignore,
              }
            });

            expect(mockWrite).toHaveBeenCalledWith(
              baseConfig.storeId,
              expect.objectContaining({
                writes: {
                  tuple_keys: [writeTuple],
                  on_duplicate: "ignore",
                },
              }),
              expect.any(Object)
            );

            mockWrite.mock.restore();
          });
        });

        describe("matrix tests for deletes only", () => {
          const deleteTuple = {
            user: "user:81684243-9356-4421-8fbf-a4f8d36aa31b",
            relation: "admin",
            object: "workspace:2",
          };

          it("should handle deletes only with onMissingDeletes Error", async () => {
            const mockWrite = mock.method(fgaClient.api, "write", async () => ({} as any));

            await fgaClient.write({
              deletes: [deleteTuple],
            }, {
              conflict: {
                onMissingDeletes: ClientWriteRequestOnMissingDeletes.Error,
              }
            });

            expect(mockWrite).toHaveBeenCalledWith(
              baseConfig.storeId,
              expect.objectContaining({
                deletes: {
                  tuple_keys: [deleteTuple],
                  on_missing: "error",
                },
              }),
              expect.any(Object)
            );

            mockWrite.mock.restore();
          });

          it("should handle deletes only with onMissingDeletes Ignore", async () => {
            const mockWrite = mock.method(fgaClient.api, "write", async () => ({} as any));

            await fgaClient.write({
              deletes: [deleteTuple],
            }, {
              conflict: {
                onMissingDeletes: ClientWriteRequestOnMissingDeletes.Ignore,
              }
            });

            expect(mockWrite).toHaveBeenCalledWith(
              baseConfig.storeId,
              expect.objectContaining({
                deletes: {
                  tuple_keys: [deleteTuple],
                  on_missing: "ignore",
                },
              }),
              expect.any(Object)
            );

            mockWrite.mock.restore();
          });
        });

        describe("matrix tests for mixed writes and deletes", () => {
          const writeTuple = {
            user: "user:81684243-9356-4421-8fbf-a4f8d36aa31b",
            relation: "admin",
            object: "workspace:1",
          };
          const deleteTuple = {
            user: "user:81684243-9356-4421-8fbf-a4f8d36aa31b",
            relation: "admin",
            object: "workspace:2",
          };

          it("should handle mixed writes and deletes with (Ignore, Ignore)", async () => {
            const mockWrite = mock.method(fgaClient.api, "write", async () => ({} as any));

            await fgaClient.write({
              writes: [writeTuple],
              deletes: [deleteTuple],
            }, {
              conflict: {
                onDuplicateWrites: ClientWriteRequestOnDuplicateWrites.Ignore,
                onMissingDeletes: ClientWriteRequestOnMissingDeletes.Ignore,
              }
            });

            expect(mockWrite).toHaveBeenCalledWith(
              baseConfig.storeId,
              expect.objectContaining({
                writes: {
                  tuple_keys: [writeTuple],
                  on_duplicate: "ignore",
                },
                deletes: {
                  tuple_keys: [deleteTuple],
                  on_missing: "ignore",
                },
              }),
              expect.any(Object)
            );

            mockWrite.mock.restore();
          });

          it("should handle mixed writes and deletes with (Ignore, Error)", async () => {
            const mockWrite = mock.method(fgaClient.api, "write", async () => ({} as any));

            await fgaClient.write({
              writes: [writeTuple],
              deletes: [deleteTuple],
            }, {
              conflict: {
                onDuplicateWrites: ClientWriteRequestOnDuplicateWrites.Ignore,
                onMissingDeletes: ClientWriteRequestOnMissingDeletes.Error,
              }
            });

            expect(mockWrite).toHaveBeenCalledWith(
              baseConfig.storeId,
              expect.objectContaining({
                writes: {
                  tuple_keys: [writeTuple],
                  on_duplicate: "ignore",
                },
                deletes: {
                  tuple_keys: [deleteTuple],
                  on_missing: "error",
                },
              }),
              expect.any(Object)
            );

            mockWrite.mock.restore();
          });

          it("should handle mixed writes and deletes with (Error, Ignore)", async () => {
            const mockWrite = mock.method(fgaClient.api, "write", async () => ({} as any));

            await fgaClient.write({
              writes: [writeTuple],
              deletes: [deleteTuple],
            }, {
              conflict: {
                onDuplicateWrites: ClientWriteRequestOnDuplicateWrites.Error,
                onMissingDeletes: ClientWriteRequestOnMissingDeletes.Ignore,
              }
            });

            expect(mockWrite).toHaveBeenCalledWith(
              baseConfig.storeId,
              expect.objectContaining({
                writes: {
                  tuple_keys: [writeTuple],
                  on_duplicate: "error",
                },
                deletes: {
                  tuple_keys: [deleteTuple],
                  on_missing: "ignore",
                },
              }),
              expect.any(Object)
            );

            mockWrite.mock.restore();
          });

          it("should handle mixed writes and deletes with (Error, Error)", async () => {
            const mockWrite = mock.method(fgaClient.api, "write", async () => ({} as any));

            await fgaClient.write({
              writes: [writeTuple],
              deletes: [deleteTuple],
            }, {
              conflict: {
                onDuplicateWrites: ClientWriteRequestOnDuplicateWrites.Error,
                onMissingDeletes: ClientWriteRequestOnMissingDeletes.Error,
              }
            });

            expect(mockWrite).toHaveBeenCalledWith(
              baseConfig.storeId,
              expect.objectContaining({
                writes: {
                  tuple_keys: [writeTuple],
                  on_duplicate: "error",
                },
                deletes: {
                  tuple_keys: [deleteTuple],
                  on_missing: "error",
                },
              }),
              expect.any(Object)
            );

            mockWrite.mock.restore();
          });
        });

        describe("with transaction.disable and conflict options", () => {
          it("should pass conflict options when transaction is disabled for writes", async () => {
            const tuple = {
              user: "user:81684243-9356-4421-8fbf-a4f8d36aa31b",
              relation: "admin",
              object: "workspace:1",
            };

            const mockWrite = mock.method(fgaClient.api, "write", async () => ({} as any));

            await fgaClient.write({
              writes: [tuple],
            }, {
              transaction: { disable: true },
              conflict: {
                onDuplicateWrites: ClientWriteRequestOnDuplicateWrites.Ignore,
              }
            });

            expect(mockWrite).toHaveBeenCalledWith(
              baseConfig.storeId,
              expect.objectContaining({
                writes: {
                  tuple_keys: [tuple],
                  on_duplicate: "ignore",
                },
              }),
              expect.any(Object)
            );

            mockWrite.mock.restore();
          });

          it("should pass conflict options when transaction is disabled for deletes", async () => {
            const tuple = {
              user: "user:81684243-9356-4421-8fbf-a4f8d36aa31b",
              relation: "admin",
              object: "workspace:1",
            };

            const mockWrite = mock.method(fgaClient.api, "write", async () => ({} as any));

            await fgaClient.write({
              deletes: [tuple],
            }, {
              transaction: { disable: true },
              conflict: {
                onMissingDeletes: ClientWriteRequestOnMissingDeletes.Ignore,
              }
            });

            expect(mockWrite).toHaveBeenCalledWith(
              baseConfig.storeId,
              expect.objectContaining({
                deletes: {
                  tuple_keys: [tuple],
                  on_missing: "ignore",
                },
              }),
              expect.any(Object)
            );

            mockWrite.mock.restore();
          });

          it("should pass both conflict options when transaction is disabled with mixed writes and deletes", async () => {
            const writeTuple = {
              user: "user:81684243-9356-4421-8fbf-a4f8d36aa31b",
              relation: "admin",
              object: "workspace:1",
            };
            const deleteTuple = {
              user: "user:81684243-9356-4421-8fbf-a4f8d36aa31b",
              relation: "admin",
              object: "workspace:2",
            };

            const mockWrite = mock.method(fgaClient.api, "write", async () => ({} as any));

            await fgaClient.write({
              writes: [writeTuple],
              deletes: [deleteTuple],
            }, {
              transaction: { disable: true },
              conflict: {
                onDuplicateWrites: ClientWriteRequestOnDuplicateWrites.Ignore,
                onMissingDeletes: ClientWriteRequestOnMissingDeletes.Error,
              }
            });

            expect(mockWrite).toHaveBeenCalledTimes(2);

            expect(mockWrite).toHaveBeenCalledWith(
              baseConfig.storeId,
              expect.objectContaining({
                writes: {
                  tuple_keys: [writeTuple],
                  on_duplicate: "ignore",
                },
              }),
              expect.any(Object)
            );

            expect(mockWrite).toHaveBeenCalledWith(
              baseConfig.storeId,
              expect.objectContaining({
                deletes: {
                  tuple_keys: [deleteTuple],
                  on_missing: "error",
                },
              }),
              expect.any(Object)
            );

            mockWrite.mock.restore();
          });

          it("should handle multiple chunks with conflict options in non-transaction mode", async () => {
            const tuples = [
              {
                user: "user:81684243-9356-4421-8fbf-a4f8d36aa31b",
                relation: "admin",
                object: "workspace:1",
              },
              {
                user: "user:81684243-9356-4421-8fbf-a4f8d36aa31b",
                relation: "admin",
                object: "workspace:2",
              }
            ];

            const mockWrite = mock.method(fgaClient.api, "write", async () => ({} as any));

            await fgaClient.write({
              writes: tuples,
            }, {
              transaction: {
                disable: true,
                maxPerChunk: 1, // Force 2 separate calls
              },
              conflict: {
                onDuplicateWrites: ClientWriteRequestOnDuplicateWrites.Ignore,
              }
            });

            expect(mockWrite).toHaveBeenCalledTimes(2);

            expect(mockWrite).toHaveBeenCalledWith(
              baseConfig.storeId,
              expect.objectContaining({
                writes: expect.objectContaining({
                  on_duplicate: "ignore",
                }),
              }),
              expect.any(Object)
            );

            mockWrite.mock.restore();
          });
        });
      });
    });

    describe("WriteTuples", () => {
      it("should properly call the Write API", async () => {
        const tuple = {
          user: "user:81684243-9356-4421-8fbf-a4f8d36aa31b",
          relation: "admin",
          object: "workspace:1",
        };
        nocks.write(baseConfig.storeId!);

        const data = await fgaClient.writeTuples([tuple], {
          authorizationModelId: "01GXSA8YR785C4FYS3C0RTG7B1",
        });

        expect(data).toMatchObject({});
      });

      it("should pass onDuplicateWrites Ignore option to write method", async () => {
        const tuple = {
          user: "user:81684243-9356-4421-8fbf-a4f8d36aa31b",
          relation: "admin",
          object: "workspace:1",
        };

        const mockWrite = mock.method(fgaClient.api, "write", async () => ({} as any));

        await fgaClient.writeTuples([tuple], {
          conflict: {
            onDuplicateWrites: ClientWriteRequestOnDuplicateWrites.Ignore,
          }
        });

        expect(mockWrite).toHaveBeenCalledWith(
          baseConfig.storeId,
          expect.objectContaining({
            writes: {
              tuple_keys: [tuple],
              on_duplicate: "ignore",
            },
          }),
          expect.any(Object)
        );

        mockWrite.mock.restore();
      });

      it("should pass onDuplicateWrites Error option to write method", async () => {
        const tuple = {
          user: "user:81684243-9356-4421-8fbf-a4f8d36aa31b",
          relation: "admin",
          object: "workspace:1",
        };

        const mockWrite = mock.method(fgaClient.api, "write", async () => ({} as any));

        await fgaClient.writeTuples([tuple], {
          conflict: {
            onDuplicateWrites: ClientWriteRequestOnDuplicateWrites.Error,
          }
        });

        expect(mockWrite).toHaveBeenCalledWith(
          baseConfig.storeId,
          expect.objectContaining({
            writes: {
              tuple_keys: [tuple],
              on_duplicate: "error",
            },
          }),
          expect.any(Object)
        );

        mockWrite.mock.restore();
      });

      it("should default to error conflict handling when onDuplicateWrites option is not specified", async () => {
        const tuple = {
          user: "user:81684243-9356-4421-8fbf-a4f8d36aa31b",
          relation: "admin",
          object: "workspace:1",
        };

        const mockWrite = mock.method(fgaClient.api, "write", async () => ({} as any));

        await fgaClient.writeTuples([tuple]);

        expect(mockWrite).toHaveBeenCalledWith(
          baseConfig.storeId,
          expect.objectContaining({
            writes: {
              tuple_keys: [tuple],
              on_duplicate: "error",
            },
          }),
          expect.any(Object)
        );

        mockWrite.mock.restore();
      });
    });

    describe("DeleteTuples", () => {
      it("should properly call the Write API", async () => {
        const tuple = {
          user: "user:81684243-9356-4421-8fbf-a4f8d36aa31b",
          relation: "admin",
          object: "workspace:1",
        };
        nocks.write(baseConfig.storeId!);

        const data = await fgaClient.deleteTuples([tuple], {
          authorizationModelId: "01GXSA8YR785C4FYS3C0RTG7B1",
        });

        expect(data).toMatchObject({});
      });

      it("should pass onMissingDeletes Ignore option to write method", async () => {
        const tuple = {
          user: "user:81684243-9356-4421-8fbf-a4f8d36aa31b",
          relation: "admin",
          object: "workspace:1",
        };

        const mockWrite = mock.method(fgaClient.api, "write", async () => ({} as any));

        await fgaClient.deleteTuples([tuple], {
          conflict: {
            onMissingDeletes: ClientWriteRequestOnMissingDeletes.Ignore,
          }
        });

        expect(mockWrite).toHaveBeenCalledWith(
          baseConfig.storeId,
          expect.objectContaining({
            deletes: {
              tuple_keys: [tuple],
              on_missing: "ignore",
            },
          }),
          expect.any(Object)
        );

        mockWrite.mock.restore();
      });

      it("should pass onMissingDeletes Error option to write method", async () => {
        const tuple = {
          user: "user:81684243-9356-4421-8fbf-a4f8d36aa31b",
          relation: "admin",
          object: "workspace:1",
        };

        const mockWrite = mock.method(fgaClient.api, "write", async () => ({} as any));

        await fgaClient.deleteTuples([tuple], {
          conflict: {
            onMissingDeletes: ClientWriteRequestOnMissingDeletes.Error,
          }
        });

        expect(mockWrite).toHaveBeenCalledWith(
          baseConfig.storeId,
          expect.objectContaining({
            deletes: {
              tuple_keys: [tuple],
              on_missing: "error",
            },
          }),
          expect.any(Object)
        );

        mockWrite.mock.restore();
      });

      it("should default to error conflict handling when onMissingDeletes option is not specified", async () => {
        const tuple = {
          user: "user:81684243-9356-4421-8fbf-a4f8d36aa31b",
          relation: "admin",
          object: "workspace:1",
        };

        const mockWrite = mock.method(fgaClient.api, "write", async () => ({} as any));

        await fgaClient.deleteTuples([tuple]);

        expect(mockWrite).toHaveBeenCalledWith(
          baseConfig.storeId,
          expect.objectContaining({
            deletes: {
              tuple_keys: [tuple],
              on_missing: "error",
            },
          }),
          expect.any(Object)
        );

        mockWrite.mock.restore();
      });
    });

    /* Relationship Queries */
    describe("Check", () => {
      it("should properly call the Check API", async () => {
        const tuple = {
          user: "user:81684243-9356-4421-8fbf-a4f8d36aa31b",
          relation: "admin",
          object: "workspace:1",
        };
        nocks.check(baseConfig.storeId!, tuple, undefined, undefined, undefined, ConsistencyPreference.HigherConsistency);

        const data = await fgaClient.check(tuple, { consistency: ConsistencyPreference.HigherConsistency });

        expect(data).toMatchObject({ allowed: expect.any(Boolean) });
      });
    });

    describe("ClientBatchCheck", () => {
      it("should properly call the Check API", async () => {
        const tuples = [{
          user: "user:81684243-9356-4421-8fbf-a4f8d36aa31b",
          relation: "admin",
          object: "workspace:1",
        }, {
          user: "user:81684243-9356-4421-8fbf-a4f8d36aa31b",
          relation: "guest",
          object: "workspace:2",
        }, {
          user: "user:81684243-9356-4421-8fbf-a4f8d36aa31b",
          relation: "reader",
          object: "workspace:3",
        }];
        const scope0 = nocks.check(defaultConfiguration.storeId!, tuples[0], defaultConfiguration.getBasePath(), { allowed: true }, 200, ConsistencyPreference.HigherConsistency).matchHeader("X-OpenFGA-Client-Method", "ClientBatchCheck");
        const scope1 = nocks.check(defaultConfiguration.storeId!, tuples[1], defaultConfiguration.getBasePath(), { allowed: false }, 200, ConsistencyPreference.HigherConsistency).matchHeader("X-OpenFGA-Client-Method", "ClientBatchCheck");
        const scope2 = nocks.check(defaultConfiguration.storeId!, tuples[2], defaultConfiguration.getBasePath(), {
          "code": "validation_error",
          "message": "relation &#39;workspace#reader&#39; not found"
        }, 400, ConsistencyPreference.HigherConsistency).matchHeader("X-OpenFGA-Client-Method", "ClientBatchCheck");
        const scope3 = nock(defaultConfiguration.getBasePath())
          .get(`/stores/${defaultConfiguration.storeId!}/authorization-models`)
          .query({ page_size: 1 })
          .reply(200, {
            authorization_models: [],
          });
        expect(scope0.isDone()).toBe(false);
        expect(scope1.isDone()).toBe(false);
        expect(scope2.isDone()).toBe(false);
        const response = await fgaClient.clientBatchCheck([tuples[0], tuples[1], tuples[2]], { consistency: ConsistencyPreference.HigherConsistency });

        expect(scope0.isDone()).toBe(true);
        expect(scope1.isDone()).toBe(true);
        expect(scope2.isDone()).toBe(true);
        expect(scope3.isDone()).toBe(false);
        expect(response.result.length).toBe(3);
        expect(response.result.sort((a, b) => String(a._request.object).localeCompare(b._request.object)))
          .toMatchObject(expect.arrayContaining([
            { _request: tuples[0], allowed: true, },
            { _request: tuples[1], allowed: false },
            { _request: tuples[2], error: expect.any(Error) },
          ]));

        // NOTE: manually clean pending mocks as we assert on _not_ being matched above.
        nock.cleanAll();
      });
    });

    describe("BatchCheck", () => {
      it("should throw error when correlationIds are duplicated", async () => {
        await expect(
          fgaClient.batchCheck({
            checks: [
              {
                user: "user:81684243-9356-4421-8fbf-a4f8d36aa31b",
                object: "workspace:1",
                relation: "viewer",
                correlationId: "cor-id",
              },
              {
                user: "user:91284243-9356-4421-8fbf-a4f8d36aa31b",
                object: "workspace:2",
                relation: "viewer",
                correlationId: "cor-id",
              },
            ]
          }
          )
        ).rejects.toThrow(new FgaValidationError("correlationId", "When calling batchCheck, correlation IDs must be unique"));
      });
      it("should return empty results when empty checks are specified", async () => {
        const response = await fgaClient.batchCheck({
          checks: [],
        });
        expect(response.result.length).toBe(0);
      });

      it("should return empty results for empty checks without a store ID", async () => {
        const client = new OpenFgaClient({ ...baseConfig, storeId: undefined!, credentials: { method: CredentialsMethod.None } });

        await expect(client.batchCheck({ checks: [] })).resolves.toEqual({ result: [] });
      });

      it("should report the model ID first when both the store and model IDs are invalid", async () => {
        const error = await fgaClient
          .batchCheck(
            { checks: [{ user: "user:anne", relation: "viewer", object: "document:1", correlationId: "cor-1" }] },
            { storeId: "bad-store", authorizationModelId: "bad-model" },
          )
          .then(() => undefined, (rejection: unknown) => rejection);

        expect(error).toBeInstanceOf(FgaValidationError);
        expect((error as FgaValidationError).field).toBe("authorizationModelId");
      });

      it("should give a check without a correlation ID one, and map its result back to it", async () => {
        let sentId: string | undefined;
        nock(defaultConfiguration.getBasePath())
          .post(`/stores/${baseConfig.storeId}/batch-check`)
          .reply(async (request: Request) => {
            const body = await request.json() as BatchCheckRequest;
            sentId = body.checks[0].correlation_id;
            return [200, { result: { [sentId]: { allowed: true } } }];
          });
        const check: ClientBatchCheckItem = { user: "user:anne", relation: "viewer", object: "document:1" };

        const response = await fgaClient.batchCheck({ checks: [check] });

        expect(typeof sentId).toBe("string");
        expect(check.correlationId).toBe(sentId);
        expect(response.result).toHaveLength(1);
        expect(response.result[0].correlationId).toBe(sentId);
        expect(response.result[0].request).toBe(check);
        expect(response.result[0].allowed).toBe(true);
      });

      it("should keep at most maxParallelRequests in flight, and return results as requests complete", async () => {
        const started: string[] = [];
        const release = new Map<string, () => void>();
        let inFlight = 0;
        let maxInFlight = 0;
        nock(defaultConfiguration.getBasePath())
          .post(`/stores/${baseConfig.storeId}/batch-check`)
          .times(4)
          .reply(async (request: Request) => {
            const body = await request.json() as BatchCheckRequest;
            const id = body.checks[0].correlation_id;
            started.push(id);
            inFlight++;
            maxInFlight = Math.max(maxInFlight, inFlight);
            await new Promise<void>((resolve) => release.set(id, resolve));
            inFlight--;
            return [200, { result: { [id]: { allowed: id !== "cor-2" } } }];
          });
        // Waits until `count` requests have reached the server. A new request starts only after a finished one has
        // been taken, so each start also marks the completion before it.
        const startedCount = async (count: number) => {
          for (let tries = 0; started.length < count && tries < 1000; tries++) {
            await new Promise((resolve) => setImmediate(resolve));
          }
          expect(started.length).toBe(count);
        };

        const pending = fgaClient.batchCheck({
          checks: ["1", "2", "3", "4"].map((id) => ({
            user: "user:anne",
            relation: "viewer",
            object: `document:${id}`,
            correlationId: `cor-${id}`,
          })),
        }, { maxBatchSize: 1, maxParallelRequests: 2 });

        await startedCount(2);
        expect(started).toEqual(["cor-1", "cor-2"]);
        // The third batch waits for one of the first two to finish.
        release.get("cor-2")!();
        await startedCount(3);
        expect(started[2]).toBe("cor-3");
        release.get("cor-3")!();
        await startedCount(4);
        release.get("cor-1")!();
        release.get("cor-4")!();

        const response = await pending;
        expect(maxInFlight).toBe(2);
        const results = response.result.map((result) => [result.correlationId, result.request.object, result.allowed]);
        // cor-2 and cor-3 finished first, in that order, while cor-1 was still in flight.
        expect(results.slice(0, 2)).toEqual([
          ["cor-2", "document:2", false],
          ["cor-3", "document:3", true],
        ]);
        expect(results.slice(2).sort()).toEqual([
          ["cor-1", "document:1", true],
          ["cor-4", "document:4", true],
        ]);
      });
      it("should handle single batch successfully", async () => {
        const mockedResponse = {
          result: {
            "cor-1": {
              allowed: true,
              error: undefined,
            },
            "cor-2": {
              allowed: false,
              error: undefined,
            },
          },
        };

        nocks.singleBatchCheck(baseConfig.storeId!, mockedResponse, undefined, ConsistencyPreference.HigherConsistency, "01GAHCE4YVKPQEKZQHT2R89MQV").matchHeader("X-OpenFGA-Client-Bulk-Request-Id", /.*/);

        const response = await fgaClient.batchCheck({
          checks: [{
            user: "user:81684243-9356-4421-8fbf-a4f8d36aa31b",
            relation: "can_read",
            object: "document",
            contextualTuples: {
              tuple_keys: [{
                user: "user:81684243-9356-4421-8fbf-a4f8d36aa31b",
                relation: "editor",
                object: "folder:product"
              }, {
                user: "folder:product",
                relation: "parent",
                object: "document:0192ab2a-d83f-756d-9397-c5ed9f3cb69a"
              }
              ]
            },
            correlationId: "cor-1",
          },
          {
            user: "folder:product",
            relation: "parent",
            object: "document:0192ab2a-d83f-756d-9397-c5ed9f3cb69a",
            correlationId: "cor-2",
          }],
        }, {
          authorizationModelId: "01GAHCE4YVKPQEKZQHT2R89MQV",
          consistency: ConsistencyPreference.HigherConsistency,
        });

        expect(response.result).toHaveLength(2);
        expect(response.result[0].allowed).toBe(true);
        expect(response.result[1].allowed).toBe(false);
      });
      it("should split batches successfully", async () => {
        const mockedResponse0 = {
          result: {
            "cor-1": {
              allowed: true,
              error: undefined,
            },
            "cor-2": {
              allowed: false,
              error: undefined,
            },
          },
        };
        const mockedResponse1 = {
          result: {
            "cor-3": {
              allowed: false,
              error: {
                input_error: ErrorCode.RelationNotFound,
                message: "relation not found",
              }
            }
          },
        };

        nocks.singleBatchCheck(baseConfig.storeId!, mockedResponse0, undefined, ConsistencyPreference.HigherConsistency, "01GAHCE4YVKPQEKZQHT2R89MQV").matchHeader("X-OpenFGA-Client-Bulk-Request-Id", /.*/);
        nocks.singleBatchCheck(baseConfig.storeId!, mockedResponse1, undefined, ConsistencyPreference.HigherConsistency, "01GAHCE4YVKPQEKZQHT2R89MQV").matchHeader("X-OpenFGA-Client-Bulk-Request-Id", /.*/);

        const response = await fgaClient.batchCheck({
          checks: [{
            user: "user:81684243-9356-4421-8fbf-a4f8d36aa31b",
            relation: "can_read",
            object: "document",
            contextualTuples: {
              tuple_keys: [{
                user: "user:81684243-9356-4421-8fbf-a4f8d36aa31b",
                relation: "editor",
                object: "folder:product"
              }, {
                user: "folder:product",
                relation: "parent",
                object: "document:0192ab2a-d83f-756d-9397-c5ed9f3cb69a"
              }
              ]
            },
            correlationId: "cor-1",
          },
          {
            user: "folder:product",
            relation: "parent",
            object: "document:0192ab2a-d83f-756d-9397-c5ed9f3cb69a",
            correlationId: "cor-2",
          },
          {
            user: "folder:product",
            relation: "can_view",
            object: "document:9992ab2a-d83f-756d-9397-c5ed9f3cj8a4",
            correlationId: "cor-3",
          }],
        }, {
          authorizationModelId: "01GAHCE4YVKPQEKZQHT2R89MQV",
          consistency: ConsistencyPreference.HigherConsistency,
          maxBatchSize: 2,
        });

        expect(response.result).toHaveLength(3);

        const resp0 = response.result.find(r => r.correlationId === "cor-1");
        const resp1 = response.result.find(r => r.correlationId === "cor-2");
        const resp2 = response.result.find(r => r.correlationId === "cor-3");

        expect(resp0?.allowed).toBe(true);
        expect(resp0?.request.user).toBe("user:81684243-9356-4421-8fbf-a4f8d36aa31b");
        expect(resp0?.request.relation).toBe("can_read");
        expect(resp0?.request.object).toBe("document");

        expect(resp1?.allowed).toBe(false);
        expect(resp1?.request.user).toBe("folder:product");
        expect(resp1?.request.relation).toBe("parent");
        expect(resp1?.request.object).toBe("document:0192ab2a-d83f-756d-9397-c5ed9f3cb69a");

        expect(resp2?.allowed).toBe(false);
        expect(resp2?.request.user).toBe("folder:product");
        expect(resp2?.request.relation).toBe("can_view");
        expect(resp2?.request.object).toBe("document:9992ab2a-d83f-756d-9397-c5ed9f3cj8a4");

        expect(resp2?.error?.input_error).toBe(ErrorCode.RelationNotFound);
        expect(resp2?.error?.message).toBe("relation not found");
      });

      it("should send every batch to the store and model the call started with", async () => {
        // A client of its own, since this test changes its store and model IDs.
        const client = new OpenFgaClient({ ...baseConfig, credentials: { method: CredentialsMethod.None } });
        const sent: { path: string; authorizationModelId?: string }[] = [];
        nock(defaultConfiguration.getBasePath())
          .post(/\/stores\/[^/]+\/batch-check$/)
          .times(3)
          .reply(async (request: Request) => {
            const body = await request.json() as BatchCheckRequest;
            sent.push({ path: new URL(request.url).pathname, authorizationModelId: body.authorization_model_id });
            // Changed while the call is still sending: the later batches must not pick this up.
            client.storeId = "01HVMMBCMGZNT3SED4Z17ECXCA";
            client.authorizationModelId = "01GXSA8YR785C4FYS3C0RTG7B1";
            return [200, { result: Object.fromEntries(body.checks.map((check) => [check.correlation_id, { allowed: true }])) }];
          });

        const response = await client.batchCheck({
          checks: ["1", "2", "3"].map((id) => ({
            user: "user:81684243-9356-4421-8fbf-a4f8d36aa31b",
            relation: "viewer",
            object: `document:${id}`,
            correlationId: `cor-${id}`,
          })),
        }, {
          maxBatchSize: 1,
          maxParallelRequests: 1,
        });

        expect(response.result).toHaveLength(3);
        expect(sent).toEqual(Array.from({ length: 3 }, () => ({
          path: `/stores/${baseConfig.storeId}/batch-check`,
          authorizationModelId: baseConfig.authorizationModelId,
        })));
      });

      it("should throw an error if auth fails", async () => {
        nock(defaultConfiguration.getBasePath())
          .post(`/stores/${baseConfig.storeId!}/batch-check`)
          .reply(401, {});

        await expect(
          fgaClient.batchCheck({
            checks: [{
              user: "user:81684243-9356-4421-8fbf-a4f8d36aa31b",
              relation: "can_read",
              object: "document",
            }],
          }),
        ).rejects.toThrow(FgaApiAuthenticationError);
      });

      it("should fallback to client's authorization model when unspecified", async () => {
        const mockedResponse = {
          result: {
            "cor-1": {
              allowed: true,
              error: undefined,
            },
            "cor-2": {
              allowed: false,
              error: undefined,
            },
          },
        };

        nocks
          .singleBatchCheck(
            baseConfig.storeId!,
            mockedResponse,
            undefined,
            undefined,
            baseConfig.authorizationModelId!,
          )
          .matchHeader("X-OpenFGA-Client-Bulk-Request-Id", /.*/);

        const response = await fgaClient.batchCheck({
          checks: [
            {
              user: "user:81684243-9356-4421-8fbf-a4f8d36aa31b",
              relation: "can_read",
              object: "document",
              contextualTuples: {
                tuple_keys: [
                  {
                    user: "user:81684243-9356-4421-8fbf-a4f8d36aa31b",
                    relation: "editor",
                    object: "folder:product",
                  },
                  {
                    user: "folder:product",
                    relation: "parent",
                    object: "document:0192ab2a-d83f-756d-9397-c5ed9f3cb69a",
                  },
                ],
              },
              correlationId: "cor-1",
            },
            {
              user: "folder:product",
              relation: "parent",
              object: "document:0192ab2a-d83f-756d-9397-c5ed9f3cb69a",
              correlationId: "cor-2",
            },
          ],
        });

        expect(response.result).toHaveLength(2);
        expect(response.result[0].allowed).toBe(true);
        expect(response.result[1].allowed).toBe(false);
      });
    });

    describe("Expand", () => {
      it("should properly call the Expand API", async () => {
        const tuple = {
          user: "user:81684243-9356-4421-8fbf-a4f8d36aa31b",
          relation: "admin",
          object: "workspace:1",
        };
        nocks.expand(baseConfig.storeId!, tuple, undefined, ConsistencyPreference.HigherConsistency);

        const data = await fgaClient.expand(tuple, { authorizationModelId: "01GXSA8YR785C4FYS3C0RTG7B1", consistency: ConsistencyPreference.HigherConsistency });

        expect(data).toMatchObject({});
      });
    });

    describe("ListObjects", () => {
      it("should call the api and return the response", async () => {
        const mockedResponse = { objects: ["document:0192ab2a-d83f-756d-9397-c5ed9f3cb69a"] };
        nocks.listObjects(baseConfig.storeId!, mockedResponse, undefined, ConsistencyPreference.HigherConsistency);

        const response = await fgaClient.listObjects({
          user: "user:81684243-9356-4421-8fbf-a4f8d36aa31b",
          relation: "can_read",
          type: "document",
          contextualTuples:
            [{
              user: "user:81684243-9356-4421-8fbf-a4f8d36aa31b",
              relation: "editor",
              object: "folder:product"
            }, {
              user: "folder:product",
              relation: "parent",
              object: "document:0192ab2a-d83f-756d-9397-c5ed9f3cb69a"
            }]
        }, {
          authorizationModelId: "01GAHCE4YVKPQEKZQHT2R89MQV",
          consistency: ConsistencyPreference.HigherConsistency,
        });

        expect(response.objects).toHaveLength(mockedResponse.objects.length);
        expect(response.objects).toEqual(expect.arrayContaining(mockedResponse.objects));
      });
    });

    describe("StreamedListObjects", () => {
      it("should stream objects and yield them incrementally", async () => {
        const objects = ["document:1", "document:2", "document:3"];
        nocks.streamedListObjects(baseConfig.storeId!, objects);


        const results: string[] = [];
        for await (const response of fgaClient.streamedListObjects({
          user: "user:81684243-9356-4421-8fbf-a4f8d36aa31b",
          relation: "can_read",
          type: "document",
        })) {
          results.push(response.object);
        }

        expect(results).toHaveLength(3);
        expect(results).toEqual(expect.arrayContaining(objects));
      });

      it("should handle custom headers", async () => {
        const objects = ["document:1"];

        nock(defaultConfiguration.getBasePath())
          .post(`/stores/${baseConfig.storeId}/streamed-list-objects`)
          .reply((request: Request) => {
            // Verify custom headers were sent
            expect(request.headers.get("x-custom-header")).toBe("custom-value");
            expect(request.headers.get("x-request-id")).toBe("test-123");

            // Return NDJSON stream
            const ndjsonResponse = objects
              .map(obj => JSON.stringify({ result: { object: obj } }))
              .join("\n") + "\n";

            return [200, Readable.from([ndjsonResponse]), {
              "Content-Type": "application/x-ndjson"
            }];
          });

        const results: string[] = [];
        for await (const response of fgaClient.streamedListObjects({
          user: "user:anne",
          relation: "owner",
          type: "document",
        }, {
          headers: {
            "X-Custom-Header": "custom-value",
            "X-Request-ID": "test-123"
          }
        })) {
          results.push(response.object);
        }

        expect(results).toEqual(objects);
      });

      it("should handle errors from the stream", async () => {
        nock(defaultConfiguration.getBasePath())
          .post(`/stores/${baseConfig.storeId}/streamed-list-objects`)
          .reply(500, { code: "internal_error", message: "Server error" });

        await expect(async () => {
          for await (const response of fgaClient.streamedListObjects({
            user: "user:anne",
            relation: "owner",
            type: "document",
          })) {
            // Should not get here
          }
        }).rejects.toThrow();

      });

      it("should throw when the stream emits an error chunk", async () => {
        const ndjsonResponse = [
          JSON.stringify({ result: { object: "document:1" } }),
          JSON.stringify({ error: { code: 13, message: "internal stream error" } }),
        ].join("\n") + "\n";

        const scope = nock(defaultConfiguration.getBasePath())
          .post(`/stores/${baseConfig.storeId}/streamed-list-objects`)
          .reply(200, () => Readable.from([ndjsonResponse]), {
            "Content-Type": "application/x-ndjson"
          });

        const results: string[] = [];
        await expect(async () => {
          for await (const response of fgaClient.streamedListObjects({
            user: "user:anne",
            relation: "owner",
            type: "document",
          })) {
            results.push(response.object);
          }
        }).rejects.toThrow("StreamedListObjects stream returned an error (code: 13): internal stream error");

        expect(scope.isDone()).toBe(true);
        expect(results).toEqual(["document:1"]);
      });

      it("should handle retry on 429 error", async () => {
        const objects = ["document:1"];

        // Create client with retry enabled
        const fgaClientWithRetry = new OpenFgaClient({
          ...baseConfig,
          credentials: { method: CredentialsMethod.None },
          retryParams: { maxRetry: 2, minWaitInMs: 10 }
        });

        // First attempt fails with 429 (called exactly once)
        nock(defaultConfiguration.getBasePath())
          .post(`/stores/${baseConfig.storeId}/streamed-list-objects`)
          .times(1)
          .reply(429, { code: "rate_limit_exceeded", message: "Rate limited" }, {
            "Retry-After": "1"
          });

        // Second attempt succeeds (retry - called exactly once)
        nocks.streamedListObjects(baseConfig.storeId!, objects);

        const results: string[] = [];
        for await (const response of fgaClientWithRetry.streamedListObjects({
          user: "user:anne",
          relation: "owner",
          type: "document",
        })) {
          results.push(response.object);
        }

        expect(results).toEqual(objects);
      });

      it("should support consistency preference", async () => {
        const objects = ["document:1"];
        nocks.streamedListObjects(baseConfig.storeId!, objects);

        const results: string[] = [];
        for await (const response of fgaClient.streamedListObjects({
          user: "user:anne",
          relation: "owner",
          type: "document",
        }, {
          consistency: ConsistencyPreference.HigherConsistency
        })) {
          results.push(response.object);
        }

        expect(results).toEqual(objects);
      });
    });

    describe("ListRelations", () => {
      it("should properly pass the request and return an allowed API response", async () => {
        const tuples = [{
          user: "user:81684243-9356-4421-8fbf-a4f8d36aa31b",
          relation: "admin",
          object: "workspace:1",
        }, {
          user: "user:81684243-9356-4421-8fbf-a4f8d36aa31b",
          relation: "guest",
          object: "workspace:1",
        }, {
          user: "user:81684243-9356-4421-8fbf-a4f8d36aa31b",
          relation: "reader",
          object: "workspace:1",
        }, {
          user: "user:81684243-9356-4421-8fbf-a4f8d36aa31b",
          relation: "viewer",
          object: "workspace:1",
        }, {
          user: "user:81684243-9356-4421-8fbf-a4f8d36aa31b",
          relation: "can_read",
          object: "workspace:1",
        }];
        const scope0 = nocks.check(defaultConfiguration.storeId!, tuples[0], defaultConfiguration.getBasePath(), { allowed: true }, undefined, ConsistencyPreference.HigherConsistency).matchHeader("X-OpenFGA-Client-Method", "ListRelations");
        const scope1 = nocks.check(defaultConfiguration.storeId!, tuples[1], defaultConfiguration.getBasePath(), { allowed: false }, undefined, ConsistencyPreference.HigherConsistency).matchHeader("X-OpenFGA-Client-Method", "ListRelations");
        const scope2 = nocks.check(defaultConfiguration.storeId!, tuples[2], defaultConfiguration.getBasePath(), { allowed: true }, undefined, ConsistencyPreference.HigherConsistency).matchHeader("X-OpenFGA-Client-Method", "ListRelations");
        const scope3 = nocks.check(defaultConfiguration.storeId!, tuples[3], defaultConfiguration.getBasePath(), { allowed: false }, undefined, ConsistencyPreference.HigherConsistency).matchHeader("X-OpenFGA-Client-Method", "ListRelations");
        const scope4 = nocks.check(defaultConfiguration.storeId!, tuples[4], defaultConfiguration.getBasePath(), { allowed: false }, undefined, ConsistencyPreference.HigherConsistency).matchHeader("X-OpenFGA-Client-Method", "ListRelations");
        const scope5 = nock(defaultConfiguration.getBasePath())
          .get(`/stores/${defaultConfiguration.storeId!}/authorization-models`)
          .query({ page_size: 1 })
          .reply(200, {
            authorization_models: [],
          });

        expect(scope0.isDone()).toBe(false);
        expect(scope1.isDone()).toBe(false);
        expect(scope2.isDone()).toBe(false);
        expect(scope3.isDone()).toBe(false);
        expect(scope4.isDone()).toBe(false);
        expect(scope5.isDone()).toBe(false);
        const response = await fgaClient.listRelations({
          user: "user:81684243-9356-4421-8fbf-a4f8d36aa31b",
          object: "workspace:1",
          relations: ["admin", "guest", "reader", "viewer"],
        }, { consistency: ConsistencyPreference.HigherConsistency });

        expect(scope0.isDone()).toBe(true);
        expect(scope1.isDone()).toBe(true);
        expect(scope2.isDone()).toBe(true);
        expect(scope3.isDone()).toBe(true);
        expect(scope4.isDone()).toBe(false);
        expect(scope5.isDone()).toBe(false);
        expect(response.relations.length).toBe(2);
        expect(response.relations.sort()).toEqual(expect.arrayContaining(["admin", "reader"]));

        // NOTE: manually clean pending mocks as we assert on _not_ being matched above.
        nock.cleanAll();
      });

      it("should throw an error if any check returns an error", async () => {
        const tuples = [{
          user: "user:81684243-9356-4421-8fbf-a4f8d36aa31b",
          relation: "admin",
          object: "workspace:1",
        }, {
          user: "user:81684243-9356-4421-8fbf-a4f8d36aa31b",
          relation: "guest",
          object: "workspace:1",
        }, {
          user: "user:81684243-9356-4421-8fbf-a4f8d36aa31b",
          relation: "reader",
          object: "workspace:1",
        }, {
          user: "user:81684243-9356-4421-8fbf-a4f8d36aa31b",
          relation: "viewer",
          object: "workspace:1",
        }, {
          user: "user:81684243-9356-4421-8fbf-a4f8d36aa31b",
          relation: "can_read",
          object: "workspace:1",
        }];
        const scope0 = nocks.check(defaultConfiguration.storeId!, tuples[0], defaultConfiguration.getBasePath(), { allowed: true }).matchHeader("X-OpenFGA-Client-Method", "ListRelations");
        const scope1 = nocks.check(defaultConfiguration.storeId!, tuples[1], defaultConfiguration.getBasePath(), { allowed: false }).matchHeader("X-OpenFGA-Client-Method", "ListRelations");
        const scope2 = nocks.check(defaultConfiguration.storeId!, tuples[2], defaultConfiguration.getBasePath(), { allowed: true }).matchHeader("X-OpenFGA-Client-Method", "ListRelations");
        // Mock all default retries+1 to exhaust them all and trigger actual failure.
        const scope3 = Array.from({ length: 4 }, () => nocks.check(defaultConfiguration.storeId!, tuples[3], defaultConfiguration.getBasePath(), "" as any, 500).matchHeader("X-OpenFGA-Client-Method", "ListRelations"));
        const scope4 = nocks.check(defaultConfiguration.storeId!, tuples[4], defaultConfiguration.getBasePath(), {
          "code": "validation_error",
          "message": "relation &#39;workspace#can_read&#39; not found"
        }, 400).matchHeader("X-OpenFGA-Client-Method", "ListRelations");
        const scope5 = nock(defaultConfiguration.getBasePath())
          .get(`/stores/${defaultConfiguration.storeId!}/authorization-models`)
          .query({ page_size: 1 })
          .reply(200, {
            authorization_models: [],
          });

        expect(scope0.isDone()).toBe(false);
        expect(scope1.isDone()).toBe(false);
        expect(scope2.isDone()).toBe(false);
        expect(scope3.every(scope => scope.isDone())).toBe(false);
        expect(scope4.isDone()).toBe(false);
        expect(scope5.isDone()).toBe(false);

        try {
          await fgaClient.listRelations({
            user: "user:81684243-9356-4421-8fbf-a4f8d36aa31b",
            object: "workspace:1",
            relations: ["admin", "guest", "reader", "viewer"],
          });
        } catch (err) {
          expect(scope0.isDone()).toBe(true);
          expect(scope1.isDone()).toBe(true);
          expect(scope2.isDone()).toBe(true);
          expect(scope3.every(scope => scope.isDone())).toBe(true);
          expect(scope4.isDone()).toBe(false);
          expect(scope5.isDone()).toBe(false);
          expect(err).toBeInstanceOf(FgaApiError);
        }

        // NOTE: manually clean pending mocks as we assert on _not_ being matched above.
        nock.cleanAll();
      });

      it("should throw an error if no relations passed", async () => {
        try {
          await fgaClient.listRelations({
            user: "user:81684243-9356-4421-8fbf-a4f8d36aa31b",
            object: "workspace:1",
          });
        } catch (err) {
          expect(err).toBeInstanceOf(FgaValidationError);
          expect((err as FgaValidationError).field).toBe("relations");
          expect((err as FgaValidationError).message).toBe("When calling listRelations, at least one relation must be passed in the relations field");
        }
      });

      it("should throw an error if auth fails", async () => {
        const tuples = [{
          user: "user:81684243-9356-4421-8fbf-a4f8d36aa31b",
          relation: "admin",
          object: "workspace:1",
        }];

        const scope0 = nocks.check(baseConfig.storeId!, tuples[0], defaultConfiguration.getBasePath(), {} as any,401);
        const scope1 = nock(defaultConfiguration.getBasePath())
          .get(`/stores/${defaultConfiguration.storeId!}/authorization-models`)
          .query({ page_size: 1 })
          .reply(401, {
            authorization_models: [],
          });
        try {
          await fgaClient.listRelations({
            user: "user:81684243-9356-4421-8fbf-a4f8d36aa31b",
            object: "workspace:1",
            relations: ["admin"],
          });
        } catch (err) {
          expect(err).toBeInstanceOf(FgaApiAuthenticationError);
        } finally {
          expect(scope0.isDone()).toBe(true);
          expect(scope1.isDone()).toBe(false);
        }

        // NOTE: manually clean pending mocks as we assert on _not_ being matched above.
        nock.cleanAll();
      });
    });

    describe("ListUsers", () => {
      it("should call the api and return the response", async () => {
        const mockedResponse: ListUsersResponse = {
          users: [{
            object: {
              type: "user",
              id: "81684243-9356-4421-8fbf-a4f8d36aa31b"
            },
          }, {
            userset: {
              type: "team",
              id: "engineering",
              relation: "member"
            },
          }, {
            wildcard: {
              type: "employee"
            }
          }]
        };
        nocks.listUsers(baseConfig.storeId!, mockedResponse, undefined, ConsistencyPreference.HigherConsistency);

        const response = await fgaClient.listUsers({
          object: {
            type: "document",
            id: "roadmap"
          },
          relation: "can_read",
          user_filters: [{
            type: "user"
          }, {
            type: "team",
            relation: "member"
          }],
          context: {},
          contextualTuples:
            [{
              user: "user:81684243-9356-4421-8fbf-a4f8d36aa31b",
              relation: "editor",
              object: "folder:product"
            }, {
              user: "folder:product",
              relation: "parent",
              object: "document:0192ab2a-d83f-756d-9397-c5ed9f3cb69a"
            }]
        }, {
          authorizationModelId: "01GAHCE4YVKPQEKZQHT2R89MQV",
          consistency: ConsistencyPreference.HigherConsistency
        });

        expect(response.users).toHaveLength(mockedResponse.users.length);
        expect(response.users[0]).toMatchObject({
          object: {
            type: "user",
            id: "81684243-9356-4421-8fbf-a4f8d36aa31b"
          },
        });
        expect(response.users[1]).toMatchObject({
          userset: {
            type: "team",
            id: "engineering",
            relation: "member"
          },
        });
        expect(response.users[2]).toMatchObject({
          wildcard: {
            type: "employee"
          }
        });
        expect(response).toEqual(mockedResponse);
      });
    });

    /* Assertions */
    describe("ReadAssertions", () => {
      it("should properly call the ReadAssertions API", async () => {
        const modelId = "01H0THVNGCSAZ6SAQVTHPH3F0Q";
        nocks.readAssertions(defaultConfiguration.storeId!, modelId);

        const data = await fgaClient.readAssertions({ authorizationModelId: modelId });

        expect(data).toMatchObject({
          authorization_model_id: modelId,
          assertions: expect.arrayContaining([]),
        });
      });
    });

    describe("WriteAssertions", () => {
      it("should properly call the WriteAssertions API", async () => {
        const modelId = "01H0THVNGCSAZ6SAQVTHPH3F0Q";
        nocks.writeAssertions(defaultConfiguration.storeId!, modelId);

        await fgaClient.writeAssertions([{
          user: "user:81684243-9356-4421-8fbf-a4f8d36aa31b",
          relation: "viewer",
          object: "document:0192ab2a-d83f-756d-9397-c5ed9f3cb69a",
          expectation: true,
        }], { authorizationModelId: modelId });

      });
    });
  });
});
