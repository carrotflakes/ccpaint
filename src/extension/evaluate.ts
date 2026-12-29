import * as api from './api';

/** 拡張のファイルの中身を、アプリの中で JavaScript に直して読み込む。型は調べない */
export async function evaluate(file: string, code: string): Promise<{ default?: unknown }> {
  const { transform } = await import('sucrase');
  const compiled = transform(code, { transforms: ['typescript', 'imports'], filePath: file, disableESTransforms: true, production: true });
  const module = { exports: {} as { default?: unknown } };
  const require = (name: string) => {
    if (name !== 'ccpaint') throw new Error(`import できるのは 'ccpaint' だけです('${name}')`);
    return api;
  };
  new Function('module', 'exports', 'require', `${compiled.code}\n//# sourceURL=ccpaint-extensions/${file}`)(module, module.exports, require);
  return module.exports;
}
