export interface DynamoDBConfig {
  region?: string;
  endpoint?: string;
  credentials?: {
    accessKeyId: string;
    secretAccessKey: string;
  };
  tableName?: string;
}

export const getDynamoDBConfig = (): DynamoDBConfig => {
  const {
    AWS_REGION,
    AWS_ACCESS_KEY_ID,
    AWS_SECRET_ACCESS_KEY,
    DYNAMODB_CHECKPOINTER_NAME,
  } = process.env;

  return {
    region: AWS_REGION || "us-east-1",
    credentials:
      AWS_ACCESS_KEY_ID && AWS_SECRET_ACCESS_KEY
        ? {
            accessKeyId: AWS_ACCESS_KEY_ID,
            secretAccessKey: AWS_SECRET_ACCESS_KEY,
          }
        : undefined,
    tableName: DYNAMODB_CHECKPOINTER_NAME || "checkpoints",
  };
};
