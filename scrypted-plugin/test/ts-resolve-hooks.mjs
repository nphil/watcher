export async function resolve(specifier, context, nextResolve) {
    try {
        return await nextResolve(specifier, context);
    } catch (error) {
        const relative = specifier.startsWith('./') || specifier.startsWith('../');
        if (relative && error?.code === 'ERR_MODULE_NOT_FOUND' && !/\.[cm]?[jt]s$/.test(specifier)) {
            return nextResolve(`${specifier}.ts`, context);
        }
        throw error;
    }
}
