import {
  DynamoDBClient,
  CreateTableCommand,
  PutItemCommand,
  GetItemCommand,
  QueryCommand,
  DescribeTableCommand,
  DeleteItemCommand,
  AttributeValue,
  UpdateTimeToLiveCommand,
} from "@aws-sdk/client-dynamodb";
import {
  BaseCheckpointSaver,
  Checkpoint,
  CheckpointMetadata,
} from "@langchain/langgraph";
import { SerializerProtocol } from "@langchain/langgraph/dist/serde/base";
import { RunnableConfig } from "@langchain/core/runnables";
import { CheckpointTuple } from "@langchain/langgraph/dist/checkpoint/base";

interface DynamoDBConfig {
  region?: string;
  credentials?: {
    accessKeyId: string;
    secretAccessKey: string;
  };
  tableName?: string;
}

// eslint-disable-next-line @typescript-eslint/no-unused-vars
interface CheckpointItem {
  thread_id: string;
  checkpoint_id: string;
  parent_id?: string;
  checkpoint: string;
  metadata: string;
}

export class DynamoDBSaver extends BaseCheckpointSaver {
  private client: DynamoDBClient;
  private tableName: string;
  private isSetup: boolean;

  constructor(
    client: DynamoDBClient,
    tableName: string = "checkpoints",
    serde?: SerializerProtocol<unknown>,
  ) {
    super(serde);
    this.client = client;
    this.tableName = tableName;
    this.isSetup = false;
  }

  static async fromConfig(config: DynamoDBConfig): Promise<DynamoDBSaver> {
    let client!: DynamoDBClient
    if(config.credentials){
    client = new DynamoDBClient({
      credentials: config.credentials,
      region: config.region || "us-east-1",
    });
  }
  else{
    client = new DynamoDBClient({
      region: config.region || "us-east-1",
    });
  }

    const tableName = config.tableName || "checkpoints";
    const saver = new DynamoDBSaver(client, tableName);
    await saver.setup();
    return saver;
  }

  private async setup(): Promise<void> {
    if (this.isSetup) return;

    try {
      await this.client.send(
        new DescribeTableCommand({ TableName: this.tableName }),
      );
      console.log(`Table ${this.tableName} already exists`);
    } catch (error: any) {
      if (error.name === "ResourceNotFoundException") {
        try {
          await this.client.send(
            new CreateTableCommand({
              TableName: this.tableName,
              KeySchema: [
                { AttributeName: "thread_id", KeyType: "HASH" },
                { AttributeName: "checkpoint_id", KeyType: "RANGE" },
              ],
              AttributeDefinitions: [
                { AttributeName: "thread_id", AttributeType: "S" },
                { AttributeName: "checkpoint_id", AttributeType: "S" },
              ],
              BillingMode: "PAY_PER_REQUEST",
            }),
          );
          console.log(`Created table ${this.tableName}`);

          let tableActive = false;
          while (!tableActive) {
            await new Promise((resolve) => setTimeout(resolve, 1000));
            const response = await this.client.send(
              new DescribeTableCommand({ TableName: this.tableName }),
            );
            tableActive = response.Table?.TableStatus === "ACTIVE";
          }
        } catch (createError) {
          console.error("Error creating table", createError);
          throw createError;
        }
      } else {
        throw error;
      }
    }

    this.isSetup = true;
    console.log("DynamoDB setup complete");
  }

  private itemToCheckpointTuple(
    item: Record<string, AttributeValue>,
    config?: RunnableConfig,
  ): CheckpointTuple {
    const thread_id = item.thread_id.S!;
    const checkpoint_id = item.checkpoint_id.S!;
    const parent_id = item.parent_id?.S;
    const checkpoint = JSON.parse(item.checkpoint.S!);
    const metadata = JSON.parse(item.metadata.S!);

    return {
      config: config || {
        configurable: {
          thread_id,
          checkpoint_id,
        },
      },
      checkpoint: checkpoint as Checkpoint,
      metadata: metadata as CheckpointMetadata,
      parentConfig: parent_id
        ? {
            configurable: {
              thread_id,
              checkpoint_id: parent_id,
            },
          }
        : undefined,
    };
  }

  async getTuple(config: RunnableConfig): Promise<CheckpointTuple | undefined> {
    await this.setup();
    const thread_id = config.configurable?.thread_id;
    const checkpoint_id = config.configurable?.checkpoint_id;

    if (!thread_id) {
      throw new Error("thread_id is required in config.configurable");
    }

    if (checkpoint_id) {
      try {
        const response = await this.client.send(
          new GetItemCommand({
            TableName: this.tableName,
            Key: {
              thread_id: { S: thread_id },
              checkpoint_id: { S: checkpoint_id },
            },
          }),
        );

        if (response.Item) {
          const checkpoint = await this.serde.parse(
            response.Item.checkpoint.S!,
          );
          const metadata = await this.serde.parse(response.Item.metadata.S!);

          return {
            config,
            checkpoint: checkpoint as Checkpoint,
            metadata: metadata as CheckpointMetadata,
            parentConfig: response.Item.parent_id?.S
              ? {
                  configurable: {
                    thread_id,
                    checkpoint_id: response.Item.parent_id.S,
                  },
                }
              : undefined,
          };
        }
      } catch (error) {
        console.error("Error retrieving checkpoint", error);
        throw error;
      }
    } else {
      try {
        const response = await this.client.send(
          new QueryCommand({
            TableName: this.tableName,
            KeyConditionExpression: "thread_id = :thread_id",
            ExpressionAttributeValues: {
              ":thread_id": { S: thread_id },
            },
            ScanIndexForward: false,
            Limit: 1,
          }),
        );

        if (response.Items && response.Items.length > 0) {
          const item = response.Items[0];
          const checkpoint = await this.serde.parse(item.checkpoint.S!);
          const metadata = await this.serde.parse(item.metadata.S!);

          return {
            config: {
              configurable: {
                thread_id: item.thread_id.S!,
                checkpoint_id: item.checkpoint_id.S!,
              },
            },
            checkpoint: checkpoint as Checkpoint,
            metadata: metadata as CheckpointMetadata,
            parentConfig: item.parent_id?.S
              ? {
                  configurable: {
                    thread_id: item.thread_id.S!,
                    checkpoint_id: item.parent_id.S,
                  },
                }
              : undefined,
          };
        }
      } catch (error) {
        console.error("Error retrieving latest checkpoint", error);
        throw error;
      }
    }

    return undefined;
  }

  async *list(
    config: RunnableConfig,
    limit?: number,
    before?: RunnableConfig,
  ): AsyncGenerator<CheckpointTuple> {
    await this.setup();
    const thread_id = config.configurable?.thread_id;

    if (!thread_id) {
      throw new Error("thread_id is required in config.configurable");
    }

    try {
      const params: any = {
        TableName: this.tableName,
        KeyConditionExpression: "thread_id = :thread_id",
        ExpressionAttributeValues: {
          ":thread_id": { S: thread_id },
        },
        ScanIndexForward: false, // Sort in descending order
      };

      if (before?.configurable?.checkpoint_id) {
        params.KeyConditionExpression += " AND checkpoint_id < :before_id";
        params.ExpressionAttributeValues[":before_id"] = {
          S: before.configurable.checkpoint_id,
        };
      }

      if (limit) {
        params.Limit = limit;
      }

      const response = await this.client.send(new QueryCommand(params));

      if (response.Items) {
        for (const item of response.Items) {
          const checkpoint = await this.serde.parse(item.checkpoint.S!);
          const metadata = await this.serde.parse(item.metadata.S!);

          yield {
            config: {
              configurable: {
                thread_id: item.thread_id.S!,
                checkpoint_id: item.checkpoint_id.S!,
              },
            },
            checkpoint: checkpoint as Checkpoint,
            metadata: metadata as CheckpointMetadata,
            parentConfig: item.parent_id?.S
              ? {
                  configurable: {
                    thread_id: item.thread_id.S!,
                    checkpoint_id: item.parent_id.S,
                  },
                }
              : undefined,
          };
        }
      }
    } catch (error) {
      console.error("Error listing checkpoints", error);
      throw error;
    }
  }

  async put(
    config: RunnableConfig,
    checkpoint: Checkpoint,
    metadata: CheckpointMetadata,
  ): Promise<RunnableConfig> {
    await this.setup();

    const thread_id = config.configurable?.thread_id;
    if (!thread_id) {
      throw new Error("thread_id is required in config.configurable");
    }

    try {
      const item: Record<string, AttributeValue> = {
        thread_id: { S: thread_id },
        checkpoint_id: { S: checkpoint.id },
        checkpoint: { S: this.serde.stringify(checkpoint) },
        metadata: { S: this.serde.stringify(metadata) },
      };

      if (config.configurable?.checkpoint_id) {
        item.parent_id = { S: config.configurable.checkpoint_id };
      }

      await this.client.send(
        new PutItemCommand({
          TableName: this.tableName,
          Item: item,
        }),
      );

      console.log(`Saved checkpoint ${checkpoint.id} for thread ${thread_id}`);
    } catch (error) {
      console.error("Error saving checkpoint", error);
      throw error;
    }

    return {
      configurable: {
        thread_id,
        checkpoint_id: checkpoint.id,
      },
    };
  }

  async delete(thread_id: string, checkpoint_id?: string): Promise<void> {
    await this.setup();

    try {
      if (checkpoint_id) {
        // Delete specific checkpoint
        await this.client.send(
          new DeleteItemCommand({
            TableName: this.tableName,
            Key: {
              thread_id: { S: thread_id },
              checkpoint_id: { S: checkpoint_id },
            },
          }),
        );
        console.log(
          `Deleted checkpoint ${checkpoint_id} for thread ${thread_id}`,
        );
      } else {
        const response = await this.client.send(
          new QueryCommand({
            TableName: this.tableName,
            KeyConditionExpression: "thread_id = :thread_id",
            ExpressionAttributeValues: {
              ":thread_id": { S: thread_id },
            },
            ProjectionExpression: "checkpoint_id",
          }),
        );

        if (response.Items && response.Items.length > 0) {
          for (const item of response.Items) {
            await this.client.send(
              new DeleteItemCommand({
                TableName: this.tableName,
                Key: {
                  thread_id: { S: thread_id },
                  checkpoint_id: item.checkpoint_id,
                },
              }),
            );
          }
          console.log(`Deleted all checkpoints for thread ${thread_id}`);
        }
      }
    } catch (error) {
      console.error("Error deleting checkpoint(s)", error);
      throw error;
    }
  }
}
